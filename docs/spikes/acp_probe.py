#!/usr/bin/env python3
"""Throwaway ACP probe for the steering spike (docs/spikes/acp-steering.md).

Talks JSON-RPC over stdio to an ACP agent and runs one scenario:

  cancel      prompt a long reply, send session/cancel after DELAY s, time the
              answer, then re-prompt in the same session (context kept?)
  resume      new process: session/resume (or session/load) SESSION, re-prompt
  concurrent  prompt a long reply, send a 2nd session/prompt while it runs

Usage:
  acp_probe.py <scenario> --log FILE [--session ID] [--delay S] -- <agent argv...>

e.g.
  acp_probe.py cancel --log grok-cancel.jsonl -- grok agent stdio --always-approve
  acp_probe.py cancel --log agy-cancel.jsonl -- agy acp --dangerously-skip-permissions

Every line in and out is written to --log with a monotonic timestamp. Prints a
short summary at the end.
"""
import argparse
import json
import os
import queue
import subprocess
import sys
import threading
import time

LONG = ("Remember the secret word PERIWINKLE. Now write a very long, detailed "
        "essay (at least 1500 words) on the history of lighthouses. Do not use "
        "any tools.")
FOLLOW = "What was the secret word I asked you to remember? Answer with the word only."
STEER = "Stop the essay. Instead just reply with the single word BANANA."
# --tools: a turn of several tool calls, to see where a steer or cancel lands.
LONG_TOOLS = ("Remember the secret word PERIWINKLE. Using your shell tool, run the command "
              "`sleep 4 && echo step N` for N = 1 to 6: one tool call per step, strictly one "
              "after another, and write 'done N' after each.")
STEER_TOOLS = "Stop running any more commands right now and reply with the single word BANANA."


class Agent:
    def __init__(self, argv, log_path, cwd):
        self.t0 = time.monotonic()
        self.log = open(log_path, "w")
        self.proc = subprocess.Popen(argv, cwd=cwd, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                     stderr=subprocess.PIPE, text=True, bufsize=1)
        self.inbox = queue.Queue()
        self.next_id = 0
        self.texts = {}  # sessionId -> agent text since last reset
        threading.Thread(target=self._read, args=(self.proc.stdout, "in"), daemon=True).start()
        threading.Thread(target=self._read, args=(self.proc.stderr, "err"), daemon=True).start()

    def now(self):
        return round(time.monotonic() - self.t0, 3)

    def _write_log(self, way, payload):
        self.log.write(json.dumps({"t": self.now(), "dir": way, "msg": payload}) + "\n")
        self.log.flush()

    def _read(self, stream, way):
        for raw in stream:
            raw = raw.rstrip("\n")
            if not raw:
                continue
            try:
                msg = json.loads(raw)
            except ValueError:
                self._write_log(way, raw)
                continue
            self._write_log(way, msg)
            if way == "in":
                self.inbox.put((self.now(), msg))
        if way == "in":
            self.inbox.put((self.now(), None))

    def send(self, msg):
        self._write_log("out", msg)
        self.proc.stdin.write(json.dumps(msg) + "\n")
        self.proc.stdin.flush()

    def request(self, method, params):
        self.next_id += 1
        self.send({"jsonrpc": "2.0", "id": self.next_id, "method": method, "params": params})
        return self.next_id

    def notify(self, method, params):
        self.send({"jsonrpc": "2.0", "method": method, "params": params})

    def pump(self, until, timeout=300):
        """Handle incoming lines until `until(msg)` is true; returns (t, msg)."""
        end = time.monotonic() + timeout
        while time.monotonic() < end:
            try:
                t, msg = self.inbox.get(timeout=0.5)
            except queue.Empty:
                continue
            if msg is None:
                raise SystemExit("agent exited")
            self._handle(msg)
            if until(msg):
                return t, msg
        raise SystemExit("timeout")

    def _handle(self, msg):
        method = msg.get("method")
        if method == "session/request_permission" and "id" in msg:
            opts = msg["params"].get("options", [])
            pick = next((o["optionId"] for o in opts if o.get("kind", "").startswith("allow")), None)
            outcome = {"outcome": "selected", "optionId": pick} if pick else {"outcome": "cancelled"}
            self.send({"jsonrpc": "2.0", "id": msg["id"], "result": {"outcome": outcome}})
        elif "id" in msg and method:
            self.send({"jsonrpc": "2.0", "id": msg["id"], "error": {"code": -32601, "message": "not offered"}})
        elif method == "session/update":
            p = msg["params"]
            u = p.get("update", {})
            if u.get("sessionUpdate") == "agent_message_chunk":
                c = u.get("content", {})
                if c.get("type") == "text":
                    self.texts[p.get("sessionId")] = self.texts.get(p.get("sessionId"), "") + c.get("text", "")

    def call(self, method, params, timeout=300):
        rid = self.request(method, params)
        return self.pump(lambda m: m.get("id") == rid and "method" not in m, timeout)

    def close(self):
        try:
            self.proc.stdin.close()
            self.proc.wait(timeout=5)
        except Exception:
            self.proc.kill()


def first_text(a, session, after_count):
    return a.pump(lambda m: len(a.texts.get(session, "")) > after_count)


def hello(a, cwd):
    _, init = a.call("initialize", {
        "protocolVersion": 1,
        "clientCapabilities": {"fs": {"readTextFile": False, "writeTextFile": False}, "terminal": False},
        "clientInfo": {"name": "acp-probe", "version": "0"},
    })
    print("initialize.result:", json.dumps(init.get("result", init.get("error")))[:1500])
    return init.get("result", {})


def new_session(a, cwd):
    _, r = a.call("session/new", {"cwd": cwd, "mcpServers": []})
    if "error" in r:
        raise SystemExit(f"session/new failed: {r['error']}")
    sid = r["result"]["sessionId"]
    print("sessionId:", sid)
    return sid


def prompt(a, sid, text):
    return a.request("session/prompt", {"sessionId": sid, "prompt": [{"type": "text", "text": text}]})


def wait_id(a, rid, timeout=300):
    return a.pump(lambda m: m.get("id") == rid and "method" not in m, timeout)


def scenario_cancel(a, cwd, args):
    hello(a, cwd)
    sid = new_session(a, cwd)
    t_start = a.now()
    p1 = prompt(a, sid, LONG_TOOLS if args.tools else LONG)
    a.pump(lambda m: m.get("method") == "session/update" and m["params"]["update"].get("sessionUpdate") in ("agent_message_chunk", "tool_call"))
    print(f"first text at {a.now() - t_start:.2f}s after prompt")
    time.sleep(args.delay)
    t_cancel = a.now()
    a.notify("session/cancel", {"sessionId": sid})
    t_end, r = wait_id(a, p1, 120)
    streamed = len(a.texts.get(sid, ""))
    print(f"prompt#1 answered {t_end - t_cancel:.3f}s after session/cancel: {json.dumps(r)[:400]}")
    print(f"text streamed before stop: {streamed} chars")
    # Late updates after the answer?
    time.sleep(3)
    print(f"text streamed 3s after answer: {len(a.texts.get(sid, ''))} chars")
    a.texts[sid] = ""
    t_p2 = a.now()
    p2 = prompt(a, sid, FOLLOW)
    t2, r2 = wait_id(a, p2, 180)
    print(f"prompt#2 answered after {t2 - t_p2:.2f}s: {json.dumps(r2)[:300]}")
    print("prompt#2 text:", repr(a.texts.get(sid, "")[:200]))
    print("SESSION", sid)


def scenario_resume(a, cwd, args):
    init = hello(a, cwd)
    caps = init.get("agentCapabilities", {})
    use = "session/resume" if (caps.get("sessionCapabilities") or {}).get("resume") is not None else "session/load"
    if args.method:
        use = args.method
    t0 = a.now()
    _, r = a.call(use, {"sessionId": args.session, "cwd": cwd, "mcpServers": []})
    print(f"{use} answered after {a.now() - t0:.2f}s: {json.dumps(r)[:400]}")
    a.texts[args.session] = ""
    t_p = a.now()
    p = prompt(a, args.session, FOLLOW)
    t, r2 = wait_id(a, p, 180)
    print(f"prompt answered after {t - t_p:.2f}s: {json.dumps(r2)[:300]}")
    print("prompt text:", repr(a.texts.get(args.session, "")[:200]))


def scenario_concurrent(a, cwd, args):
    hello(a, cwd)
    sid = new_session(a, cwd)
    t_start = a.now()
    p1 = prompt(a, sid, LONG_TOOLS if args.tools else LONG)
    a.pump(lambda m: m.get("method") == "session/update" and m["params"]["update"].get("sessionUpdate") in ("agent_message_chunk", "tool_call"))
    print(f"first text at {a.now() - t_start:.2f}s after prompt")
    time.sleep(args.delay)
    before = len(a.texts.get(sid, ""))
    t_p2 = a.now()
    p2 = prompt(a, sid, STEER_TOOLS if args.tools else STEER)
    answers = {}
    while len(answers) < 2:
        t, m = a.pump(lambda m: m.get("id") in (p1, p2) and "method" not in m, 300)
        answers[m["id"]] = (t, m)
        which = "prompt#1" if m["id"] == p1 else "prompt#2"
        print(f"{which} answered {t - t_p2:.3f}s after prompt#2 sent: {json.dumps(m)[:400]}"
              f" (text so far {len(a.texts.get(sid, ''))} chars)")
    full = a.texts.get(sid, "")
    print(f"text before prompt#2: {before} chars; total: {len(full)}; BANANA in text: {'BANANA' in full.upper()}")
    print("tail:", repr(full[-300:]))
    print("SESSION", sid)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("scenario", choices=["cancel", "resume", "concurrent"])
    ap.add_argument("--log", required=True)
    ap.add_argument("--session")
    ap.add_argument("--method", choices=["session/resume", "session/load"])
    ap.add_argument("--delay", type=float, default=3.0)
    ap.add_argument("--cwd", default=os.getcwd())
    ap.add_argument("--tools", action="store_true", help="tool-calling turn instead of an essay")
    cut = sys.argv.index("--")
    args = ap.parse_args(sys.argv[1:cut])
    argv = sys.argv[cut + 1:]
    a = Agent(argv, args.log, args.cwd)
    try:
        {"cancel": scenario_cancel, "resume": scenario_resume, "concurrent": scenario_concurrent}[args.scenario](
            a, args.cwd, args)
    finally:
        a.close()


if __name__ == "__main__":
    main()
