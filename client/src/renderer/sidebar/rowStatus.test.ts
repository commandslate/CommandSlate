import assert from "node:assert/strict";
import { test } from "node:test";

import type { ChatBackgroundWork, ThreadListGit, ThreadListRow } from "../../engine/wire.ts";
import { shownWork, workLine } from "../chat/_lib/backgroundWork.ts";
import { mateWaits, overlapChecked, overlapMark, overlapSays, rowSays, rowTone, rowWord, watchAsWorking, withWatch } from "./rowStatus.ts";

test("a teammate waits on the operator from its chat or from its Home", () => {
  assert.equal(mateWaits({ state: "idle" }), false);
  assert.equal(mateWaits({ state: "needsYou" }), true);
  assert.equal(mateWaits({ state: "working", homeWaiting: 2 }), true);
  assert.equal(mateWaits({ state: "idle", homeWaiting: 0 }), false);
});

const git = (over: Partial<ThreadListGit> = {}): ThreadListGit => ({ changed: 0, added: 3, deleted: 1, ahead: 1, behind: 0, behindBase: 0, conflictFiles: [], ...over });

test("a row meeting no thread has no overlap mark, before the radar runs or after", () => {
  assert.equal(overlapMark(undefined), undefined);
  assert.equal(overlapMark(git()), undefined);
  assert.equal(overlapMark(git({ overlaps: [], overlapsCheckedAt: now })), undefined);
});

test("a clean overlap is the subtle mark, a predicted conflict the strong one, and conflicts win", () => {
  const clean = git({ overlaps: [{ threadId: "t-b", kind: "overlap", files: ["a.ts"] }], overlapsCheckedAt: now });
  assert.deepEqual(overlapMark(clean), { kind: "overlap", count: 1, first: "t-b" });
  assert.equal(overlapSays(overlapMark(clean)!), "Changes the same files as another thread");
  const both = git({
    overlaps: [
      { threadId: "t-c", kind: "conflict", files: ["b.ts"] },
      { threadId: "t-b", kind: "overlap", files: ["a.ts"] },
    ],
  });
  // The click jumps to the thread it would conflict with, not the clean one.
  assert.deepEqual(overlapMark(both), { kind: "conflict", count: 1, first: "t-c" });
  assert.equal(overlapSays(overlapMark(both)!), "Would conflict with another thread");
  const two = git({ overlaps: [{ threadId: "x", kind: "conflict", files: [] }, { threadId: "y", kind: "conflict", files: [] }] });
  assert.equal(overlapSays(overlapMark(two)!), "Would conflict with 2 other threads");
});

test("the card says when the radar last looked, so a stale answer shows", () => {
  assert.equal(overlapChecked(git(), now), undefined);
  assert.equal(overlapChecked(git({ overlaps: [], overlapsCheckedAt: now - 10_000 }), now), "Checked just now · commits only");
  assert.equal(overlapChecked(git({ overlaps: [], overlapsCheckedAt: now - minutes(12) }), now), "Checked 12m ago · commits only");
});

const now = 1_000_000_000;
const minutes = (n: number) => n * 60_000;

test("a watching row says what it watches and for how long, with a count for several", () => {
  const one = { kind: "watching" as const, count: 1, text: "deploy log", since: now - minutes(4) };
  assert.equal(rowSays(one, { now }), "Watching · deploy log · 4m");
  assert.equal(rowSays({ ...one, count: 2 }, { now }), "Watching 2 · deploy log · 4m");
  assert.equal(rowSays({ ...one, since: now - 5_000 }, { now }), "Watching · deploy log · <1m");
  assert.equal(rowSays({ ...one, since: now - minutes(65) }, { now }), "Watching · deploy log · 1h 5m");
});

test("a row whose sub-agents still work says how many, with what else it watches", () => {
  const says = (watch: { count: number; agents?: number }) => rowSays(rowWord({ kind: "worked", millis: 0 }, 0, { ...watch, label: "Review the diff", since: now - minutes(12) }), { now });
  assert.equal(says({ count: 1, agents: 1 }), "1 agent working · 12m");
  assert.equal(says({ count: 2, agents: 2 }), "2 agents working · 12m");
  assert.equal(says({ count: 3, agents: 2 }), "2 agents working, watching 1 · 12m");
});

test("a watch takes the working tone and says what it watches, unless something waits on the operator", () => {
  const watch = { count: 2, label: "tail", since: now - minutes(4) };
  const said = { kind: "watching" as const, count: 2, text: "tail", since: now - minutes(4) };
  // No tone of its own: the row's working colour and spinner.
  assert.equal(rowTone(said), undefined);
  // This engine keeps the status as it is and puts the watch beside working.
  assert.deepEqual(rowWord({ kind: "worked", millis: minutes(9) }, minutes(9), watch), said);
  assert.deepEqual(rowWord({ kind: "ready", ahead: 1 }, 0, watch), said);
  assert.equal(rowSays(rowWord({ kind: "merged" }, 0, watch), { now }), "Watching 2 · tail · 4m");
  // What waits on the operator wins the line.
  const asked = { kind: "questions" as const, count: 1 };
  assert.equal(rowWord(asked, 0, watch), asked);
  assert.equal(withWatch({ kind: "waiting" }, watch)?.kind, "waiting");
  // An older engine's own watching status stands, with the watch on its row or not.
  assert.equal(rowWord(said, 0), said);
  // A send that did not go still needs the operator first.
  assert.equal(rowTone(said, "notSent"), "needsYou");
});

test("a watching row counts as working, from an older engine too", () => {
  const watching = { count: 1, label: "deploy log", since: now };
  const row = (over: Partial<ThreadListRow>): ThreadListRow => ({
    id: "t-1",
    group: "recent",
    working: false,
    waitingOnYou: false,
    questions: 0,
    hasChanges: false,
    merged: false,
    inReview: false,
    status: { kind: "worked", millis: 0 },
    ...over,
  });
  // An older engine: a watching status, not working, among the recent.
  const old = row({ watching, status: { kind: "watching", count: 1, text: "deploy log", since: now } });
  assert.deepEqual(watchAsWorking(old), { ...old, working: true, group: "working" });
  // This engine already says so: the row is kept as it came.
  const fresh = row({ watching, working: true, group: "working" });
  assert.equal(watchAsWorking(fresh), fresh);
  // No watch, or archived: as it came.
  const quiet = row({});
  assert.equal(watchAsWorking(quiet), quiet);
  const archived = row({ watching, group: "archived" });
  assert.equal(watchAsWorking(archived), archived);
});

test("a ready row says the time it worked, and a merged row keeps Merged", () => {
  assert.deepEqual(rowWord({ kind: "ready", ahead: 4 }, minutes(42)), { kind: "worked", millis: minutes(42) });
  const merged = { kind: "merged" as const };
  assert.equal(rowWord(merged, 0), merged);
  assert.equal(rowSays(merged), "Merged");
  assert.equal(rowTone(merged), "merged");
});

const work = (over: Partial<ChatBackgroundWork>): ChatBackgroundWork => ({
  id: "b1",
  kind: "monitor",
  label: "deploy log",
  status: "running",
  startedAt: now - minutes(4),
  ...over,
});

test("the strip says a watch's time while it runs, then how it ended", () => {
  assert.equal(workLine(work({}), now), "deploy log · 4m");
  assert.equal(workLine(work({ status: "completed", exitCode: 0 }), now), "deploy log finished, exit 0");
  assert.equal(workLine(work({ status: "failed", exitCode: 1 }), now), "deploy log failed, exit 1");
  assert.equal(workLine(work({ status: "failed" }), now), "deploy log failed");
  assert.equal(workLine(work({ status: "stopped" }), now), "deploy log stopped");
});

test("a dismissed failure leaves the strip, and only a failure can be", () => {
  const failed = work({ id: "f", status: "failed", exitCode: 1 });
  const running = work({ id: "r" });
  const dismissed = new Set(["t1\nf", "t1\nr"]);
  assert.deepEqual(shownWork([failed, running], "t1", dismissed), [running]);
  assert.deepEqual(shownWork([failed, running], "t2", dismissed), [failed, running], "another thread's dismissal is not this one's");
});
