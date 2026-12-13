import assert from "node:assert/strict";
import { test } from "node:test";

import type { ThreadListRow, ThreadRecord } from "../../../engine/wire.ts";
import { pluginThread, threadRowsKey } from "./threadView.ts";

const record: ThreadRecord = {
  id: "t-1",
  title: "Auth",
  provider: "claude",
  worktrees: [{ folder: "api", branch: "feat/auth", path: "/w/api", baseBranch: "main" } as NonNullable<ThreadRecord["worktrees"]>[number]],
  lastWorkedAt: "2026-12-11T10:00:00",
  workedMs: 1200,
  finished: "Done: login works",
  lastReport: "Built and tested",
  lastReportAt: "2026-12-11T10:01:00",
};

const row: ThreadListRow = {
  id: "t-1",
  group: "recent",
  working: false,
  waitingOnYou: false,
  questions: 0,
  hasChanges: true,
  merged: false,
  inReview: false,
  status: { kind: "ready", ahead: 3 },
  git: { changed: 0, added: 0, deleted: 0, ahead: 3, behind: 0, base: "main", behindBase: 1, conflictFiles: [], overlaps: [{ threadId: "t-2", kind: "conflict", files: ["src/a.ts"] }], overlapsCheckedAt: 5 },
  ci: {
    repos: [{ repo: "api", branch: "feat/auth", state: "failed", checks: [{ name: "test", state: "failed", url: "https://ci/1", startedAt: 1 }] }],
    mergeRequests: [{ repo: "api", merged: false, saysMergeRequest: false, number: 7, url: "https://pr/7", into: "main" }],
    state: "failed",
  },
} as ThreadListRow;

test("a thread carries its record's state and the app's live reading", () => {
  const t = pluginThread(record, row, "/ws", false);
  assert.equal(t.space, "/ws");
  assert.equal(t.provider, "claude");
  assert.equal(t.finished, "Done: login works");
  assert.equal(t.needsYou, null);
  assert.deepEqual(t.report, { text: "Built and tested", at: "2026-12-11T10:01:00" });
  assert.deepEqual(t.status, { group: "recent", kind: "ready", working: false, waitingOnYou: false, asleep: false, watching: false, hasChanges: true, inReview: false });
  assert.deepEqual(t.branches, [{ repo: "api", branch: "feat/auth", path: "/w/api", base: "main" }]);
});

test("git and CI only come with the git permission", () => {
  const without = pluginThread(record, row, "/ws", false);
  assert.ok(!("git" in without) && !("ci" in without));
  const t = pluginThread(record, row, "/ws", true);
  assert.equal(t.git?.ahead, 3);
  assert.deepEqual(t.git?.overlaps, [{ threadId: "t-2", kind: "conflict", files: ["src/a.ts"] }]);
  assert.equal(t.ci?.state, "failed");
  assert.deepEqual(t.ci?.repos[0]?.checks, [{ name: "test", state: "failed", url: "https://ci/1", allowedToFail: false }]);
  assert.deepEqual(t.ci?.requests, [{ repo: "api", number: 7, url: "https://pr/7", into: "main", merged: false, mergeRequest: false }]);
  assert.equal(t.git?.landed, false);
  assert.deepEqual(t.git?.landedIn, []);
  const landed = pluginThread(record, { ...row, git: { ...row.git!, landed: true, landedIn: ["origin/main", "v1.2.0"] } }, "/ws", true);
  assert.equal(landed.git?.landed, true);
  assert.deepEqual(landed.git?.landedIn, ["origin/main", "v1.2.0"]);
});

test("a thread whose row is not read yet says so", () => {
  const t = pluginThread(record, undefined, null, true);
  assert.equal(t.status, null);
  assert.equal(t.git, null);
  assert.equal(t.ci, null);
});

test("the rows' key changes with what plugins see, not with timings", () => {
  const key = threadRowsKey({ "t-1": row });
  assert.equal(threadRowsKey({ "t-1": { ...row, git: { ...row.git!, overlapsCheckedAt: 99 } } }), key);
  assert.notEqual(threadRowsKey({ "t-1": { ...row, working: true } }), key);
  assert.notEqual(threadRowsKey({ "t-1": { ...row, ci: { ...row.ci!, state: "passed" } } }), key);
});
