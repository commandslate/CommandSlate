import assert from "node:assert/strict";
import { test } from "node:test";

import type { ChatMessage, ThreadListRow, ThreadRecord } from "../../../engine/wire.ts";
import {
  activityOf,
  cappedReport,
  dotOf,
  groupMerge,
  isActive,
  mergeDetail,
  mergeOf,
  QUIET_AFTER_MS,
  quietFor,
  relayFrom,
  reportVerdict,
  settledAt,
  subThreadState,
  subThreadsOf,
  tally,
} from "./subThreads.ts";

const thread = (over: Partial<ThreadRecord> = {}): ThreadRecord => ({ id: "t-a1", title: "Sub A", parentId: "t-c1", ...over });
const row = (over: Partial<ThreadListRow> = {}): ThreadListRow =>
  ({ id: "t-a1", group: "idle", working: false, waitingOnYou: false, questions: 0, hasChanges: false, merged: false, inReview: false, status: { kind: "worked" }, ...over }) as ThreadListRow;
const msg = (over: Partial<ChatMessage>): ChatMessage => ({ id: `m${over.seq ?? 0}`, seq: 0, kind: "tool", text: "", at: 0, ...over });

test("a report's verdict is how it opens, else what its first line says", () => {
  assert.equal(reportVerdict("Done. Branch x, tests pass."), "done");
  assert.equal(reportVerdict("Blocked: needs the API repo."), "blocked");
  assert.equal(reportVerdict("FAILED: cargo test, 2 failures"), "failed");
  assert.equal(reportVerdict("The card ships; build is failing on lint."), "failed");
  assert.equal(reportVerdict("Card shipped, 0 failed."), "done");
  assert.equal(reportVerdict("I am blocked on a decision"), "blocked");
  assert.equal(reportVerdict(""), undefined);
  assert.equal(reportVerdict(undefined), undefined);
});

test("the real thread state wins over what a report said", () => {
  const reported = thread({ reportedAt: "2026-12-03T10:00:00Z", lastReport: "Done." });
  assert.equal(subThreadState(reported, row({ working: true })), "working");
  assert.equal(subThreadState(reported, row({ working: true, waitingOnYou: true })), "needsApproval");
  assert.equal(subThreadState(thread({ needsYou: "Pick a model" }), row()), "needsApproval");
  assert.equal(subThreadState(reported, row()), "done");
  assert.equal(subThreadState(thread({ reportedAt: "x", lastReport: "Blocked: no repo" }), row()), "waitingOnCoordinator");
  assert.equal(subThreadState(thread({ reportedAt: "x", lastReport: "Here is where I got to" }), row()), "done");
  assert.equal(subThreadState(thread({ lastReport: "Failed: tests" }), row()), "failed");
  assert.equal(subThreadState(thread(), row(), { failed: true }), "failed");
  assert.equal(subThreadState(thread(), row()), "stopped");
  assert.equal(subThreadState(thread({ outcome: "abandoned", lastReport: "Done." }), row()), "stopped");
  assert.equal(subThreadState(thread({ outcome: "merged" }), row()), "done");
});

test("failed and stopped are told apart, and each state has its light", () => {
  assert.equal(dotOf("failed"), "error");
  assert.equal(dotOf("stopped"), "idle");
  assert.equal(dotOf("working"), "working");
  assert.equal(dotOf("waitingOnCoordinator"), "waiting");
  assert.equal(dotOf("needsApproval"), "waiting");
  assert.equal(dotOf("done"), "done");
  assert.ok(isActive("working") && isActive("waitingOnCoordinator") && !isActive("done") && !isActive("failed"));
});

test("a working row with no event for a while reads quiet; any other state never does", () => {
  assert.equal(quietFor("working", 0, QUIET_AFTER_MS - 1), undefined);
  assert.equal(quietFor("working", 0, QUIET_AFTER_MS + 5), QUIET_AFTER_MS + 5);
  assert.equal(quietFor("done", 0, QUIET_AFTER_MS * 10), undefined);
  assert.equal(quietFor("working", undefined, QUIET_AFTER_MS * 10), undefined);
});

test("activity is the latest step, the plan, the last event and a failed last turn", () => {
  const plan = [
    { text: "Engine", status: "completed" as const },
    { text: "Card", status: "inProgress" as const, activeForm: "Drawing the card" },
    { text: "Tests", status: "pending" as const },
  ];
  const a = activityOf([
    msg({ seq: 1, kind: "tool", text: "TodoWrite", plan, at: 100 }),
    msg({ seq: 2, kind: "tool", text: "Bash: cargo test\nmore", at: 200, resolvedAt: 900 }),
  ]);
  assert.equal(a.now, "Bash: cargo test");
  assert.equal(a.plan?.length, 3);
  assert.equal(a.lastEventAt, 900);
  assert.equal(a.failed, false);
  const talking = activityOf([msg({ seq: 1, kind: "tool", plan, at: 1 }), msg({ seq: 2, kind: "assistant", text: "Thinking it over", at: 2 })]);
  assert.equal(talking.now, "Drawing the card");
  assert.equal(activityOf([msg({ kind: "error", text: "boom", at: 3 })]).failed, true);
  assert.equal(activityOf([msg({ kind: "error", text: "stopped", cancelled: true, at: 3 })]).failed, false);
  assert.deepEqual(activityOf([]), { now: undefined, plan: undefined, lastEventAt: undefined, failed: false });
});

test("a relay from a thread names it; anything else is not one", () => {
  assert.deepEqual(relayFrom('[Message from thread "Sub A" (t-a1b2)] Done.\nBranch x'), { title: "Sub A", id: "t-a1b2", body: "Done.\nBranch x" });
  assert.equal(relayFrom("[Message from the operator by slatectl] hi"), null);
  assert.equal(relayFrom("Done."), null);
});

test("a coordinator's sub-threads in the order they started", () => {
  const all = [
    thread({ id: "t-b", createdAt: "2026-12-03T10:05:00Z" }),
    thread({ id: "t-x", parentId: "t-other" }),
    thread({ id: "t-a", createdAt: "2026-12-03T10:00:00Z" }),
    { id: "t-c1", title: "Lead" },
  ];
  assert.deepEqual(subThreadsOf(all, "t-c1").map((t) => t.id), ["t-a", "t-b"]);
});

test("the capped report is its first five lines", () => {
  assert.deepEqual(cappedReport("a\n\nb\nc"), { text: "a\nb\nc", more: false });
  assert.deepEqual(cappedReport("1\n2\n3\n4\n5\n6"), { text: "1\n2\n3\n4\n5", more: true });
});

const merge = (state: string, message = "app: merged feature/a into feature/lead.") => ({
  coordinatorMerge: { state, at: "2026-12-03T10:00:00Z", repos: [{ repo: "app", branch: "feature/a", into: "feature/lead", outcome: state, message }] },
});

test("a row reads where its work stands on the coordinator's branch", () => {
  assert.equal(mergeOf(thread(merge("merged"))), "merged");
  assert.equal(mergeOf(thread(merge("conflicted"))), "conflicted");
  assert.equal(mergeOf(thread(merge("pending"))), "pending");
  assert.equal(mergeOf(thread(merge("nothing"))), undefined);
  assert.equal(mergeOf(thread()), undefined);
  assert.equal(mergeDetail(thread(merge("merged"))), "app: merged feature/a into feature/lead.");
});

test("a done report whose work conflicts with the coordinator's branch is not done yet", () => {
  const said = { lastReport: "Done. Branch feature/a, tests pass.", reportedAt: "2026-12-03T10:00:00Z" };
  assert.equal(subThreadState(thread({ ...said, ...merge("merged") }), row()), "done");
  assert.equal(subThreadState(thread({ ...said, ...merge("conflicted") }), row()), "waitingOnCoordinator");
  // Sent back and at work on it.
  assert.equal(subThreadState(thread({ ...said, ...merge("conflicted") }), row({ working: true })), "working");
});

test("the footer counts the group merged into the coordinator and sent back", () => {
  const all = [thread(merge("merged")), thread(merge("conflicted")), thread(merge("merged")), thread()];
  assert.deepEqual(groupMerge(all), { merged: 2, conflicted: 1, total: 4 });
  assert.deepEqual(groupMerge([]), { merged: 0, conflicted: 0, total: 0 });
});

test("the tally counts each state, and the group settles at its latest report or turn", () => {
  assert.deepEqual(tally(["working", "done", "working"]), { working: 2, done: 1 });
  const at = settledAt([thread({ lastReportAt: "2026-12-03T10:00:00Z" }), thread({ lastWorkedAt: "2026-12-03T11:00:00Z" }), thread()]);
  assert.equal(at, Date.parse("2026-12-03T11:00:00Z"));
});
