import assert from "node:assert/strict";
import { test } from "node:test";

import type { SessionInfo } from "../../../engine/wire.ts";
import { goneTabs } from "./terminalTab.ts";

const session = (sessionId: string, running = true): SessionInfo => ({
  sessionId,
  key: { boardDir: "/ws", paneId: sessionId },
  pid: 1,
  running,
  bufferedBytes: 0,
  startedAt: "2026-12-08T10:00:00Z",
  label: "Terminal",
  attached: false,
  kind: "pty",
});

test("a run the engine no longer lists goes, as does a shell the engine forgot", () => {
  const tabs = { ids: ["shell", "run", "live"], shells: { shell: 1 }, active: "run", seq: 1 };
  assert.deepEqual(goneTabs(tabs, [session("live")], new Set(["shell", "run", "live"])), ["shell", "run"]);
});

test("a shell that exited goes; a run that exited stays with its output", () => {
  const tabs = { ids: ["shell", "run"], shells: { shell: 1 }, active: "run", seq: 1 };
  assert.deepEqual(goneTabs(tabs, [session("shell", false), session("run", false)], new Set(["shell", "run"])), ["shell"]);
});

test("a tab no list has held yet stays, so a list asked before it was added does not drop it", () => {
  const tabs = { ids: ["new"], shells: { new: 1 }, active: "new", seq: 1 };
  assert.deepEqual(goneTabs(tabs, [], new Set()), []);
});
