import assert from "node:assert/strict";
import { test } from "node:test";

import type { Teammate, TeammateChatReply, TeammateHomeReply } from "../../../engine/wire.ts";
import { homeLanes, until, whenWords } from "./homeLanes.ts";

const NOW = Date.parse("2026-12-08T10:00:00Z");
const HOUR = 3_600_000;

const home: TeammateHomeReply = {
  type: "teammateHome",
  automations: [
    { id: "weekly", name: "Changelog", prompt: "p", when: { every: "weekly", day: "thu", at: "17:00" }, paused: true },
    { id: "daily", name: "Triage", prompt: "p", when: { every: "daily", at: "09:00" }, nextMs: NOW + 2 * HOUR },
    { id: "done", name: "Review", prompt: "p", when: { on: "thread.finished" } },
  ],
  runs: [
    { id: "r2", automationId: "daily", name: "Triage", trigger: "daily at 09:00", startedMs: NOW - 60_000, status: "running" },
    { id: "r1", automationId: "daily", name: "Triage", trigger: "daily at 09:00", startedMs: NOW - 25 * HOUR, endedMs: NOW - 24 * HOUR, status: "failed", result: "rate limited", late: true },
  ],
  refused: [{ id: "x", source: "linear-mod", atMs: NOW - HOUR }],
  threads: [
    { threadId: "t1", title: "Fix login", status: "blocked", note: "Which branch?" },
    { threadId: "t2", title: "Docs", status: "other" },
    { threadId: "t3", title: "Old", status: "finished" },
  ],
};

const mate = { id: "m", name: "Ops", state: "needsYou", caption: "Cap at 3 or 5?" } as Teammate;

test("what waits on the operator comes first: approvals, the question, refused triggers and blocked threads", () => {
  const chat = { approvals: [{ requestId: "a1", tool: "Bash", input: {} }] } as unknown as TeammateChatReply;
  const lanes = homeLanes(home, mate, chat, NOW);
  assert.deepEqual(lanes.needsYou.map((i) => i.kind), ["approval", "question", "refused", "threadRunning"]);
  assert.equal(lanes.needsYou[3].detail, "Which branch?");
  assert.equal(lanes.needsYou[2].source, "linear-mod");
});

test("a standing proposal stands in for the question", () => {
  const chat = { proposal: { id: "p", kind: "thread", title: "Add search", status: "proposed", repo: "app" } } as unknown as TeammateChatReply;
  const kinds = homeLanes(home, mate, chat, NOW).needsYou.map((i) => i.kind);
  assert.ok(kinds.includes("thread") && !kinds.includes("question"));
});

test("runs in flight are in progress, settled ones closed with their outcome and catch-up", () => {
  const lanes = homeLanes(home, mate, null, NOW);
  assert.deepEqual(lanes.inProgress.map((i) => i.title), ["Docs", "Triage"]);
  const failed = lanes.closed.find((i) => i.kind === "run");
  assert.equal(failed?.state, "error");
  assert.equal(failed?.caughtUp, true);
  assert.match(failed?.detail ?? "", /rate limited/);
  assert.ok(lanes.closed.some((i) => i.title === "Old"));
});

test("a thread that has ended its turn is closed, and one on a turn is in progress", () => {
  const idle = homeLanes(home, mate, null, NOW, () => false);
  assert.ok(!idle.inProgress.some((i) => i.title === "Docs"));
  assert.equal(idle.closed.find((i) => i.title === "Docs")?.detail, "Turn done, not merged yet");
  assert.ok(homeLanes(home, mate, null, NOW, (id) => id === "t2").inProgress.some((i) => i.title === "Docs"));
  assert.ok(idle.needsYou.some((i) => i.title === "Fix login"), "a blocked thread still waits on you");
});

test("planned automations run soonest first, paused last, each worded", () => {
  const planned = homeLanes(home, mate, null, NOW).planned;
  assert.deepEqual(planned.map((i) => i.id), ["daily", "done", "weekly"]);
  assert.equal(planned[0].detail, "Every day at 09:00");
  assert.equal(planned[0].when, "in 2 h");
  assert.equal(planned[1].when, "On event");
  assert.equal(planned[2].paused, true);
  assert.equal(planned[2].detail, "Thursdays at 17:00");
});

test("schedules and events read as words", () => {
  assert.equal(whenWords({ every: "hourly", at: ":5" }), "Every hour at :05");
  assert.equal(whenWords({ every: "weekdays", at: "08:30" }), "Weekdays at 08:30");
  assert.equal(whenWords({ cron: "*/15 * * * *" }), "Cron */15 * * * *");
  assert.equal(whenWords({ on: "file.changed", path: "SPEC.md" }), "When SPEC.md changes");
  assert.equal(whenWords({ on: "bot.trigger", source: "issues" }), "When issues asks");
  assert.equal(until(NOW + 30_000, NOW), "in a moment");
  assert.equal(until(NOW + 3 * 24 * HOUR, NOW), "in 3 d");
});

test("with nothing read yet the lanes are empty", () => {
  const lanes = homeLanes(null, undefined, null, NOW);
  assert.deepEqual(lanes, { needsYou: [], inProgress: [], planned: [], closed: [] });
});
