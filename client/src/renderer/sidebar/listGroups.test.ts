import assert from "node:assert/strict";
import { test } from "node:test";

import type { Teammate, ThreadGroup, ThreadRecord } from "../../engine/wire.ts";
import { groupDropIndex, groupedRows, groupOf, groupStep, movesInto } from "./listGroups.ts";
import { spaceRows, type MateThread, type ThreadState } from "./spaceList.ts";

/** A thread with its branch cut, unless [extra] says otherwise. */
const thread = (id: string, extra: Partial<ThreadRecord> = {}): ThreadRecord => ({ id, title: id, createdAt: "2026-01-01", worktrees: [{ folder: "/r", path: "/w", branch: id, provenance: "created" }], ...extra }) as ThreadRecord;
const group = (id: string, threadIds: string[] = []): ThreadGroup => ({ id, name: id, threadIds });

/** A space's own thread rows, in the list's order, as the sidebar takes them. */
function rowsOf(threads: ThreadRecord[], states: Record<string, ThreadState> = {}): MateThread[] {
  return spaceRows(threads, [], (t) => states[t.id] ?? "recent").filter((r): r is MateThread => r.kind === "thread");
}

const ids = (rows: MateThread[]) => rows.map((r) => r.thread.id);

test("with no groups the list is drawn as it always was", () => {
  assert.equal(groupedRows(rowsOf([thread("a"), thread("b")]), []), null);
});

test("new and pinned threads stay on top, then the groups in their order, then the ungrouped rest", () => {
  const rows = rowsOf([
    thread("old", { lastActiveAt: "2026-02-01" }),
    thread("new", { lastActiveAt: "2026-03-01" }),
    thread("pin", { pinned: true }),
    thread("fresh", { worktrees: [] }),
    thread("later", { lastActiveAt: "2026-04-01" }),
    thread("now", { lastActiveAt: "2026-05-01" }),
  ]);
  const laid = groupedRows(rows, [group("current", ["old", "now"]), group("upcoming", ["later"]), group("empty")])!;
  assert.deepEqual(ids(laid.lead), ["fresh", "pin"]);
  assert.deepEqual(
    laid.groups.map((g) => [g.group.id, ids(g.rows)]),
    [
      ["current", ["now", "old"]],
      ["upcoming", ["later"]],
      ["empty", []],
    ],
  );
  assert.deepEqual(ids(laid.rest), ["new"]);
});

test("a pinned thread in a group is drawn in its group, and a thread is in one group only", () => {
  const rows = rowsOf([thread("pin", { pinned: true }), thread("a")]);
  const laid = groupedRows(rows, [group("one", ["pin", "a"]), group("two", ["a"])])!;
  assert.deepEqual(laid.lead, []);
  assert.deepEqual(ids(laid.groups[0]!.rows), ["pin", "a"]);
  assert.deepEqual(laid.groups[1]!.rows, []);
  assert.equal(groupOf([group("one", ["a"]), group("two", ["a"])], "a")?.id, "one");
});

test("sub-threads ride under their parent into its group and count on it", () => {
  const rows = rowsOf([thread("parent"), thread("child", { parentId: "parent" }), thread("other")], { child: "needsYou", parent: "working" });
  const laid = groupedRows(rows, [group("g", ["parent"])])!;
  assert.deepEqual(ids(laid.groups[0]!.rows), ["parent"]);
  assert.deepEqual(laid.groups[0]!.rows[0]!.subs.map((s) => s.thread.id), ["child"]);
  assert.equal(laid.groups[0]!.working, 1);
  assert.equal(laid.groups[0]!.waiting, 1);
  assert.deepEqual(ids(laid.rest), ["other"]);
});

test("an archived or deleted thread leaves its group's rows quietly", () => {
  const rows = rowsOf([thread("a"), thread("gone", { archivedAt: "2026-06-01" })]);
  const laid = groupedRows(rows, [group("g", ["a", "gone", "deleted"])])!;
  assert.deepEqual(ids(laid.groups[0]!.rows), ["a"]);
});

test("a teammate's thread is never among the rows grouped: it stays under its bot", () => {
  const team = [{ id: "m-1", name: "Bot", state: "idle" } as Teammate];
  const all = spaceRows([thread("mine"), thread("bots", { fromTeammate: { id: "m-1" } as ThreadRecord["fromTeammate"] })], team, () => "recent");
  // The sidebar groups its own rows only, as it lists them (passes leaves a bot's out).
  const own = all.filter((r): r is MateThread => r.kind === "thread" && !r.by);
  const laid = groupedRows(own, [group("g", ["bots"])])!;
  assert.deepEqual(laid.groups[0]!.rows, []);
  assert.deepEqual(ids(laid.rest), ["mine"]);
});

test("groups reorder by drag and by Move up and Move down", () => {
  const groups = [group("a"), group("b"), group("c")];
  assert.equal(groupDropIndex(groups, "a", "c", true), 2);
  assert.equal(groupDropIndex(groups, "c", "a", false), 0);
  assert.equal(groupDropIndex(groups, "a", "b", false), null);
  assert.equal(groupStep(groups, "a", -1), null);
  assert.equal(groupStep(groups, "a", 1), 1);
  assert.equal(groupStep(groups, "c", 1), null);
});

test("a thread let go on the group it is already in moves nothing", () => {
  const groups = [group("a", ["t"]), group("b")];
  assert.equal(movesInto(groups, "t", "a"), false);
  assert.equal(movesInto(groups, "t", "b"), true);
});
