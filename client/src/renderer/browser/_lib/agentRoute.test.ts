import assert from "node:assert/strict";
import { test } from "node:test";

import type { BrowserControlNotice } from "../../../shared/browserControl.ts";
import { holdsThread, routeBrowserControl, type RouteView } from "./agentRoute.ts";

const notice = (threadId: string, action = "snapshot", params: Record<string, unknown> = {}, workspaceDir = "/w"): BrowserControlNotice => ({
  type: "browserControl",
  workspaceDir,
  threadId,
  request: { requestId: "bc-1", action, params, timeoutSeconds: 20 },
});

const main: RouteView = { workspaceDir: "/w", view: "thread", threadId: "t1", popped: ["t2"], poppedThread: null };
const popped: RouteView = { workspaceDir: "/w", view: "thread", threadId: "t2", popped: [], poppedThread: "t2" };

test("only the window showing a thread drives its browser; a popped thread answers from its own window", () => {
  assert.deepEqual(routeBrowserControl(main, notice("t1")), { kind: "drive", opens: null });
  assert.deepEqual(routeBrowserControl(main, notice("t2")), { kind: "ignore" });
  assert.deepEqual(routeBrowserControl(popped, notice("t2")), { kind: "drive", opens: null });
  assert.deepEqual(routeBrowserControl(popped, notice("t1")), { kind: "ignore" });
});

test("a thread the operator is not looking at, or another workspace's, is never driven", () => {
  assert.equal(routeBrowserControl(main, notice("t3")).kind, "unavailable");
  assert.equal(routeBrowserControl({ ...main, view: "board" }, notice("t1")).kind, "unavailable");
  assert.equal(routeBrowserControl(main, notice("t1", "snapshot", {}, "/other")).kind, "unavailable");
});

test("a thread's deck is held by exactly one window, and a request with no thread by none", () => {
  assert.equal(holdsThread(main, "t1"), true);
  assert.equal(holdsThread(main, "t2"), false);
  assert.equal(holdsThread(popped, "t2"), true);
  assert.equal(holdsThread(popped, "t1"), false);
  assert.equal(holdsThread(main, ""), false);
  // A teammate's window holds no thread's deck.
  assert.equal(holdsThread({ popped: [], poppedThread: null, teammateWindow: true }, "t1"), false);
});

test("navigating to a URL opens the Browser on it; history moves open nothing", () => {
  assert.deepEqual(routeBrowserControl(main, notice("t1", "navigate", { url: "example.com" })), { kind: "drive", opens: "https://example.com/" });
  assert.deepEqual(routeBrowserControl(main, notice("t1", "navigate", { url: "back" })), { kind: "drive", opens: null });
});
