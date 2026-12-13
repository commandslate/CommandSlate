#!/usr/bin/env python3
"""Prints an acp_probe.py log as a timeline, runs of streamed chunks folded."""
import json
import sys

FOLD = ("agent_message_chunk", "agent_thought_chunk", "tool_call_update", "usage_update")

prev, n = None, 0
for line in open(sys.argv[1]):
    e = json.loads(line)
    m = e["msg"]
    if not isinstance(m, dict):
        print(e["t"], e["dir"], str(m)[:200])
        continue
    if m.get("method") == "session/update":
        u = m["params"]["update"]
        k = u.get("sessionUpdate")
        if k == prev and k in FOLD:
            n += 1
            continue
        if prev:
            print(f"   (x{n} {prev})")
        prev, n = k, 1
        print(e["t"], "update", k, json.dumps(u)[:220])
    else:
        if prev:
            print(f"   (x{n} {prev})")
            prev = None
        print(e["t"], e["dir"], json.dumps(m)[:260])
if prev:
    print(f"   (x{n} {prev})")
