// A phone reaches a terminal only when it is its thread's own, and a
// terminal's bytes reach it as plain lines.
import assert from "node:assert/strict";
import test from "node:test";

import type { Reply } from "../../engine/wire.ts";
import type { RequestBody } from "../../shared/bridge.ts";
import { PhoneFeed, runId } from "./feed.ts";
import { phoneAct as parseAct } from "./policy.ts";
import { localShell, Screen } from "./terminals.ts";

const DIR = "/data/workspaces/shop";
const session = (sessionId: string, paneId: string, kind: "pty" | "pipe" = "pty") => ({ sessionId, key: { boardDir: DIR, paneId }, pid: 1, running: true, bufferedBytes: 0, startedAt: "", label: "Terminal", attached: false, kind });

function feedWith() {
  const typed: [string, string][] = [];
  const asked: { type: string }[] = [];
  const feed = new PhoneFeed();
  feed.connected({
    input: (sessionId, data) => void typed.push([sessionId, data]),
    ask: async (body: RequestBody): Promise<Reply> => {
      const b = body as { type: string };
      asked.push(b);
      if (b.type === "spawn") return { type: "spawned", sessionId: "new" } as unknown as Reply;
      if (b.type === "threadGit") return { type: "threadGit", threadId: "t1", checkouts: [] } as unknown as Reply;
      if (b.type === "workspaces") return { type: "workspaces", workspaces: [{ name: "shop", label: "Shop", workspaceDir: DIR, folders: [] }] } as unknown as Reply;
      if (b.type === "threads") return { type: "threads", threads: [{ id: "t1", title: "One" }, { id: "t11", title: "Other" }], working: [] } as unknown as Reply;
      if (b.type === "threadList") return { type: "threadList", workspaceDir: DIR, rows: [] } as unknown as Reply;
      if (b.type === "list")
        return { type: "sessions", sessions: [session("mine", "deck-term-t1-1"), session("other", "deck-term-t11-1"), session("panel", "desktop-term-9"), session("chat", "chat-t1", "pipe"), session("run", "run-node-web-dev")] } as unknown as Reply;
      if (b.type === "runList") return { type: "runList", workspaceDir: DIR, groups: [{ threadId: "t1", sessions: [{ sessionId: "run", threadId: "t1", title: "web dev" }] }] } as unknown as Reply;
      if (b.type === "attach") return { type: "attached", sessionId: (body as { sessionId: string }).sessionId } as unknown as Reply;
      return { type: "ok" } as unknown as Reply;
    },
  });
  return { feed, typed, asked };
}

test("a phone sees and types into its thread's own terminals only", async () => {
  const { feed, typed, asked } = feedWith();
  await new Promise((done) => setTimeout(done, 50));
  const listed = await feed.act({ verb: "terms", thread: "t1" });
  assert.deepEqual(listed.terms?.map((one) => one.id).sort(), [runId("mine"), runId("run")].sort());

  feed.output("mine", Buffer.from("never asked for"));
  await feed.act({ verb: "termType", thread: "t1", term: runId("mine"), text: "ls", key: "enter" });
  assert.deepEqual(typed, [["mine", "ls\r"]]);
  feed.output("mine", Buffer.from("\x1b[32mok\x1b[0m\r\n"));
  assert.equal((await feed.act({ verb: "term", thread: "t1", term: runId("mine") })).term?.text, "ok\n");

  // Another thread's shell, the bottom panel's, and the agent's own chat.
  for (const sessionId of ["other", "panel", "chat"]) {
    await assert.rejects(feed.act({ verb: "termType", thread: "t1", term: runId(sessionId), text: "x" }));
    await assert.rejects(feed.act({ verb: "termEnd", thread: "t1", term: runId(sessionId) }));
  }
  assert.equal(typed.length, 1);
  assert.equal(asked.filter((a) => a.type === "kill" || a.type === "runStop").length, 0);

  // Ending its own: a shell is closed, a run stopped.
  await feed.act({ verb: "termEnd", thread: "t1", term: runId("mine") });
  await feed.act({ verb: "termEnd", thread: "t1", term: runId("run") });
  assert.deepEqual(asked.filter((a) => a.type === "kill" || a.type === "runStop"), [{ type: "kill", sessionId: "mine" }, { type: "runStop", sessionId: "run" }]);

  // Opening one names nothing but the thread: this computer's shell, on the thread's next pane.
  await feed.act({ verb: "termOpen", thread: "t1" });
  const [spawn] = asked.filter((a) => a.type === "spawn") as unknown as { key: { boardDir: string; paneId: string }; commandLine: string; thread: string }[];
  assert.deepEqual(spawn?.key, { boardDir: DIR, paneId: "deck-term-t1-2" });
  assert.equal(spawn?.commandLine, localShell());
  assert.equal(spawn?.thread, "t1");
});

test("a terminal ask names a known key and nothing to start", () => {
  assert.ok(parseAct({ verb: "termType", thread: "t", term: "x", key: "ctrl-c" }));
  assert.equal(parseAct({ verb: "termType", thread: "t", term: "x", key: "f1" }), null);
  assert.equal(parseAct({ verb: "termType", thread: "t", term: "x" }), null);
  assert.equal(parseAct({ verb: "termType", thread: "t", term: "x", text: "ls", command: "sh" }), null);
  assert.ok(parseAct({ verb: "termType", thread: "t", term: "x", key: "ctrl-r" }));
  assert.equal(parseAct({ verb: "termType", thread: "t", term: "x", key: "ctrl-[" }), null);
  assert.equal(parseAct({ verb: "terms", thread: "t", cwd: "/" }), null);
  // A new shell is this computer's own, where the thread works.
  for (const extra of ["command", "commandLine", "cwd", "workingDirectory", "shell", "env"]) assert.equal(parseAct({ verb: "termOpen", thread: "t", [extra]: "x" }), null);
  assert.equal(parseAct({ verb: "sideAsk", thread: "t", text: "why?", attachments: ["/etc/passwd"] }), null);
});

test("a terminal's bytes become plain lines", () => {
  const screen = new Screen();
  screen.write("10%\r50%\r100%\n\x1b]0;title\x07\x1b[1mdone\x1b[");
  screen.write("0m\n");
  assert.equal(screen.text(), "100%\ndone\n");
});
