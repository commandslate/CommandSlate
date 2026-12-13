import assert from "node:assert/strict";
import { test } from "node:test";

import type { WorktreeRow } from "../../../engine/wire.ts";
import { cleanUpPlan, RECENT_MS } from "./cleanUp.ts";

const NOW = 1_800_000_000_000;
const row = (path: string, more: Partial<WorktreeRow> = {}): WorktreeRow => ({ repo: "/r", path, primary: false, missing: false, locked: false, live: false, branch: `b/${path}`, ...more });
const plan = (rows: WorktreeRow[], builds: [string, number][] = [], archives = true) =>
  cleanUpPlan(rows, { builds: new Map(builds), sizes: new Map(builds.map(([p, b]) => [p, b * 2])), archives, clears: true, now: NOW });
const summary = (rows: WorktreeRow[], builds: [string, number][] = [], archives = true) => plan(rows, builds, archives).items.map((i) => `${i.action} ${i.row.path}${i.ticked ? "" : " (unticked)"}`);

test("a merged leftover with nothing to lose is archived, or deleted without wtm5", () => {
  assert.deepEqual(summary([row("a", { merged: true })]), ["archive a"]);
  assert.deepEqual(summary([row("a", { merged: true })], [], false), ["delete a"]);
});

test("a merged leftover holding anything a delete loses is not offered, and counts as held", () => {
  const risky = [
    row("dirty", { merged: true, dirty: true }),
    row("unpushed", { merged: true, unpushed: 2 }),
    row("ignored", { merged: true, atRisk: { count: 1, paths: [".env"], complete: true } }),
    row("unmerged"),
  ];
  const p = plan(risky);
  assert.deepEqual(p.items, []);
  assert.equal(p.held, 4);
});

test("a gone folder's record is forgotten, unless something keeps it", () => {
  assert.deepEqual(summary([row("gone", { missing: true }), row("held", { missing: true, kept: "thread" })]), ["forget gone"]);
});

test("build output is offered where nothing runs, a thread's too, and a recent one starts unticked", () => {
  const rows = [
    row("old", { kept: "thread", changedAt: NOW - RECENT_MS - 1 }),
    row("recent", { changedAt: NOW - 60_000 }),
    row("live", { live: true, kept: "live" }),
    row("running", { running: [{ kind: "run", title: "dev", sessionId: "s" }] }),
    row("empty"),
  ];
  assert.deepEqual(
    summary(rows, [
      ["old", 5],
      ["recent", 9],
      ["live", 9],
      ["running", 9],
    ]),
    ["clear recent (unticked)", "clear old"],
  );
});

test("a worktree that goes whole is not also offered for its build, and the main checkout never is", () => {
  assert.deepEqual(
    summary(
      [row("m", { merged: true }), row("main", { primary: true })],
      [
        ["m", 5],
        ["main", 5],
      ],
    ),
    ["archive m"],
  );
});

test("groups come in order, the biggest first within each", () => {
  const rows = [row("c1"), row("g", { missing: true }), row("t1", { merged: true }), row("c2"), row("t2", { merged: true })];
  assert.deepEqual(
    summary(rows, [
      ["c1", 1],
      ["c2", 3],
      ["t1", 1],
      ["t2", 4],
    ]),
    ["archive t2", "archive t1", "forget g", "clear c2", "clear c1"],
  );
});
