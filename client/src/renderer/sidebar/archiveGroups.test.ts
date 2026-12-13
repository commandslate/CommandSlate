import assert from "node:assert/strict";
import { test } from "node:test";

import type { ThreadRecord } from "../../engine/wire.ts";
import { archiveGroups, matches, whenOf } from "./archiveGroups.ts";

const now = new Date(2026, 11, 8, 15, 0);
const at = (daysBack: number, hour = 12) => new Date(2026, 11, 8 - daysBack, hour).toISOString();
const thread = (id: string, extra: Partial<ThreadRecord> = {}): ThreadRecord => ({ id, title: id, createdAt: at(60), ...extra }) as ThreadRecord;

test("an archive time falls in today, yesterday, this week, this month or older, by local days", () => {
  assert.equal(whenOf(at(0, 0), now), "today");
  assert.equal(whenOf(at(1, 23), now), "yesterday");
  assert.equal(whenOf(at(6), now), "week");
  assert.equal(whenOf(at(7), now), "month");
  assert.equal(whenOf(at(29), now), "month");
  assert.equal(whenOf(at(30), now), "older");
  assert.equal(whenOf("", now), "older");
});

test("the search keeps threads with every word in their title, repos or branches", () => {
  const t = thread("a", { title: "Rate limit the API", folders: ["/src/acme-api"], worktrees: [{ branch: "cs/rate-limit" }] } as Partial<ThreadRecord>);
  assert.ok(matches(t, ""));
  assert.ok(matches(t, "rate API"));
  assert.ok(matches(t, "acme-api"));
  assert.ok(matches(t, "CS/RATE"));
  assert.ok(!matches(t, "rate webhook"));
});

test("the Archive lists matches newest archived first, in their groups, leaving empty groups out", () => {
  const groups = archiveGroups(
    [thread("old", { archivedAt: at(40) }), thread("today", { archivedAt: at(0) }), thread("later today", { archivedAt: at(0, 14) }), thread("lastWeek", { archivedAt: at(3) })],
    "",
    now,
  );
  assert.deepEqual(
    groups.map((g) => [g.when, g.threads.map((t) => t.id)]),
    [
      ["today", ["later today", "today"]],
      ["week", ["lastWeek"]],
      ["older", ["old"]],
    ],
  );
  assert.deepEqual(archiveGroups([thread("x", { archivedAt: at(0) })], "nothing", now), []);
});
