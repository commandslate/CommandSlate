import assert from "node:assert/strict";
import { test } from "node:test";

import type { ChatBuild } from "../../../engine/wire.ts";
import { buildVerb, elapsedOf, formatElapsed, glanceLines, looksLikeError, todoProgress } from "./liveWork.ts";

const build = (over: Partial<ChatBuild>): ChatBuild => ({ messageId: "m", label: "cargo test", kind: "test", outcome: "running", startedAt: 0, ...over });

test("elapsed reads as seconds, minutes or hours", () => {
  assert.equal(formatElapsed(8_400), "8s");
  assert.equal(formatElapsed((4 * 60 + 12) * 1000), "4m 12s");
  assert.equal(formatElapsed((63 * 60 + 5) * 1000), "1h 03m");
  assert.equal(formatElapsed(-50), "0s");
  assert.equal(elapsedOf({ startedAt: 1000, endedAt: 4000 }, 99_000), 3000);
  assert.equal(elapsedOf({ startedAt: 1000 }, 5000), 4000);
});

test("a build's verb is its verdict, else what it is doing", () => {
  assert.equal(buildVerb(build({})), "Testing");
  assert.equal(buildVerb(build({ outcome: "succeeded" })), "Passed");
  assert.equal(buildVerb(build({ kind: "build", outcome: "succeeded" })), "Built");
  assert.equal(buildVerb(build({ kind: "monitor" })), "Watching");
  assert.equal(buildVerb(build({ kind: "command", outcome: "succeeded" })), "Ran");
  assert.equal(buildVerb(build({ outcome: "failed" })), "Failed");
  assert.equal(buildVerb(build({ outcome: "stopped" })), "Stopped");
});

test("a closed card shows a run's last lines, a failure's breaking ones, a pass none", () => {
  const lines = ["a", "b", "error: one", "c", "FAIL two", "d"];
  assert.deepEqual(glanceLines(build({ lines })), ["c", "FAIL two", "d"]);
  assert.deepEqual(glanceLines(build({ outcome: "failed", lines })), ["error: one", "FAIL two"]);
  assert.deepEqual(glanceLines(build({ outcome: "succeeded", lines })), []);
  assert.ok(looksLikeError("src/a.c:3: fatal error"));
  assert.ok(!looksLikeError("test ok"));
});

test("plan progress counts the done steps", () => {
  assert.deepEqual(todoProgress([{ text: "a", status: "completed" }, { text: "b", status: "inProgress" }]), { done: 1, total: 2 });
});
