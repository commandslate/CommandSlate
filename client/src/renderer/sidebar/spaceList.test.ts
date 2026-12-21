import assert from "node:assert/strict";
import { test } from "node:test";

import type { Teammate, ThreadRecord } from "../../engine/wire.ts";
import {
  focusFollowing,
  focusStepped,
  focusOf,
  idleThreads,
  spaceWaitCount,
  splitByFocus,
  mateShown,
  passes,
  reordered,
  rowId,
  rowThreadIds,
  spaceRows,
  spaceShown,
  spacesInOrder,
  threadsByMate,
  waitingCount,
  waitingOnly,
  waits,
  type MateThread,
  type SpaceFilter,
  type SubNode,
  type ThreadState,
} from "./spaceList.ts";

const thread = (id: string, extra: Partial<ThreadRecord> = {}): ThreadRecord => ({ id, title: id, createdAt: "2026-01-01", ...extra }) as ThreadRecord;
const mate = (id: string): Teammate => ({ id, name: id, state: "idle" }) as Teammate;

test("a space lists teammates first, then working, pinned, needs-you and recent threads, newest first", () => {
  const states: Record<string, ThreadState> = { waits: "needsYou", runs: "working", pinnedRuns: "working" };
  const rows = spaceRows(
    [
      thread("old", { lastActiveAt: "2026-02-01" }),
      thread("new", { lastActiveAt: "2026-03-01" }),
      thread("runs", { lastActiveAt: "2026-04-01" }),
      thread("waits"),
      thread("pinned", { pinned: true }),
      thread("pinnedRuns", { pinned: true, lastActiveAt: "2026-01-01" }),
    ],
    [mate("juno")],
    (t) => states[t.id] ?? "recent",
  );
  assert.deepEqual(rows.map(rowId), ["juno", "runs", "pinnedRuns", "pinned", "waits", "new", "old"]);
});

test("a space leaves archived threads out and rides sub-threads under their coordinator", () => {
  const rows = spaceRows([thread("lead"), thread("sub", { parentId: "lead" }), thread("gone", { archivedAt: "2026-01-02" })], [], () => "recent");
  assert.deepEqual(rows.map(rowId), ["lead"]);
  assert.deepEqual(rows[0]?.kind === "thread" && rows[0].subs.map((s) => s.thread.id), ["sub"]);
});

test("a teammate's threads ride under it whatever the filter, never in the list", () => {
  const from = (id: string) => ({ fromTeammate: { id, name: id } });
  const states: Record<string, ThreadState> = { asks: "needsYou" };
  const rows = spaceRows(
    [thread("mine"), thread("built", from("juno")), thread("asks", from("juno")), thread("kept", { ...from("juno"), pinned: true }), thread("left", from("gone")), thread("sub", { ...from("juno"), parentId: "mine" })],
    [mate("juno")],
    (t) => states[t.id] ?? "recent",
  );
  const ids = (filter: SpaceFilter) => rows.filter((row) => passes(row, filter)).map(rowId);
  assert.deepEqual(ids("all"), ["kept", "mine", "left"], "pinned, and a teammate no longer on the team, stay in the list");
  assert.deepEqual(ids("needsYou"), [], "a filter narrows the list below the bots, never what is under them");
  assert.deepEqual(threadsByMate(rows).get("juno")?.map((r) => r.thread.id), ["asks", "built"]);
  for (const filter of ["working", "pinned"] as const) assert.ok(!ids(filter).some((id) => ["built", "asks"].includes(id)), `never listed under ${filter}`);
  const lead = rows.find((r) => rowId(r) === "mine");
  assert.deepEqual(lead?.kind === "thread" && lead.subs.map((s) => s.thread.id), ["sub"], "a sub-thread stays under its coordinator");
});

test("a coordinator a plugin starts as a builder's own nests under the builder, never as a row of its own", () => {
  // The record createThread with teammateId writes (tmown1), beside one started from a ticket card with no owner.
  const owned = thread("owned", { coordinator: true, fromTeammate: { id: "mate-b", name: "Bo" } } as Partial<ThreadRecord>);
  const rows = spaceRows([owned, thread("card"), thread("sub", { parentId: "owned" })], [mate("mate-b")], () => "recent");
  const row = rows.find((r) => rowId(r) === "owned");
  assert.equal(row?.kind === "thread" && row.by, "mate-b");
  assert.deepEqual(threadsByMate(rows).get("mate-b")?.map((r) => r.thread.id), ["owned"]);
  assert.deepEqual(
    rows.filter((r) => passes(r, "all")).map(rowId),
    ["card"],
    "only the unowned thread is a top-level row",
  );
  assert.deepEqual(row?.kind === "thread" && row.subs.map((s) => s.thread.id), ["sub"], "its sub-threads ride under it");
});

/** A row's subtree as nested ids. */
const tree = (subs: SubNode[]): unknown[] => subs.map((n) => (n.subs.length ? [n.thread.id, tree(n.subs)] : n.thread.id));

test("sub-threads nest at any depth, and the roll-up counts every open one under the row", () => {
  const states: Record<string, ThreadState> = { a: "working", a1: "needsYou", b: "working" };
  const rows = spaceRows(
    [thread("lead"), thread("a", { parentId: "lead" }), thread("a1", { parentId: "a" }), thread("a2", { parentId: "a", archivedAt: "2026-01-03" }), thread("b", { parentId: "lead", createdAt: "2026-01-02" })],
    [],
    (t) => states[t.id] ?? "recent",
  );
  assert.deepEqual(rows.map(rowId), ["lead"]);
  const lead = rows[0] as MateThread;
  assert.deepEqual(tree(lead.subs), [["a", ["a1"]], "b"], "an archived sub-thread leaves the list for the Archive");
  assert.deepEqual(lead.rollup, { total: 3, working: 2, needsYou: 1 });
  assert.equal(waits(lead), true);
  assert.equal(waitingCount(lead), 1);
  assert.deepEqual(tree(waitingOnly(lead.subs)), [["a", ["a1"]]], "only the path to what waits");
});

test("attempts asked for in a thread share its row, and stand alone once it is closed", () => {
  const tried = { attemptGroup: "ag", attemptRoot: "root" };
  const states: Record<string, ThreadState> = { a: "working", sub: "needsYou" };
  const list = (root: Partial<ThreadRecord>) =>
    spaceRows([thread("root", root), thread("a", tried), thread("b", tried), thread("sub", { parentId: "b" }), thread("other")], [], (t) => states[t.id] ?? "recent") as MateThread[];
  const rows = list({});
  assert.deepEqual(rows.map(rowId), ["root", "other"], "one row, where the working attempt stood");
  assert.deepEqual(rows[0]!.asked?.map((a) => a.thread.id), ["a", "b"]);
  assert.deepEqual(rows[0]!.rollup, { total: 3, working: 1, needsYou: 1 });
  assert.deepEqual(rowThreadIds(rows[0]!), ["root", "sub"], "a Shift range over it takes no attempt");
  assert.equal(list({ archivedAt: "2026-01-02" })[0]!.attempts?.length, 2);
});

test("a row whose sub-thread needs you ranks with needs-you and passes every filter", () => {
  const states: Record<string, ThreadState> = { asks: "needsYou", runs: "working" };
  const rows = spaceRows(
    [thread("lead", { lastActiveAt: "2026-01-01" }), thread("asks", { parentId: "lead" }), thread("runs", { lastActiveAt: "2026-03-01" }), thread("idle", { lastActiveAt: "2026-04-01" })],
    [],
    (t) => states[t.id] ?? "recent",
  );
  assert.deepEqual(rows.map(rowId), ["runs", "lead", "idle"], "a working thread goes over one that waits");
  const ids = (filter: SpaceFilter) => rows.filter((row) => passes(row, filter)).map(rowId);
  assert.deepEqual(ids("needsYou"), ["lead"]);
  assert.deepEqual(ids("working"), ["runs", "lead"], "its parent shows under the filter, with the roll-up");
  assert.deepEqual(ids("pinned"), ["lead"]);
});

test("a bot's coordinator brings its nested sub-threads under the bot, and its cap counts top-level threads only", () => {
  const from = { fromTeammate: { id: "juno", name: "Juno" } };
  const states: Record<string, ThreadState> = { deep: "needsYou" };
  const rows = spaceRows(
    [
      thread("c1", { ...from, lastActiveAt: "2026-05-01" }),
      thread("c2", { ...from, lastActiveAt: "2026-04-01" }),
      thread("c3", { ...from, lastActiveAt: "2026-03-01" }),
      thread("c4", { ...from, lastActiveAt: "2026-02-01" }),
      thread("c5", { ...from, lastActiveAt: "2026-01-01" }),
      thread("s1", { parentId: "c1" }),
      thread("s2", { parentId: "c1" }),
      thread("s11", { parentId: "s1" }),
      thread("deep", { parentId: "s2" }),
    ],
    [mate("juno")],
    (t) => states[t.id] ?? "recent",
  );
  assert.deepEqual(rows.filter((r) => passes(r, "all")).map(rowId), [], "drawn under the bot, not in the list");
  const mine = threadsByMate(rows).get("juno")!;
  assert.deepEqual(mine.map((r) => r.thread.id), ["c1", "c2", "c3", "c4", "c5"], "the one with a waiting sub-thread first");
  assert.deepEqual(tree(mine[0]!.subs), [["s1", ["s11"]], ["s2", ["deep"]]]);
  const { shown, more } = mateShown(mine, 3);
  assert.deepEqual(shown.map((r) => r.thread.id), ["c1", "c2", "c3"]);
  assert.equal(more, 2);
  assert.deepEqual(mateShown(mine, 3, true).shown.map((r) => r.thread.id), ["c1"], "folded, what waits still shows");
});

test("past the cap, a bot's thread that waits on you still shows", () => {
  const from = { fromTeammate: { id: "juno", name: "Juno" } };
  const rows = spaceRows(
    ["a", "b", "c", "d", "e"].map((id, at) => thread(id, { ...from, lastActiveAt: `2026-0${9 - at}-01` })),
    [mate("juno")],
    () => "needsYou",
  );
  const mine = threadsByMate(rows).get("juno")!;
  assert.deepEqual(mateShown(mine, 3), { shown: mine, more: 0 });
});

test("a space shows its first threads, and past the cap only the pinned, waiting, working and open ones", () => {
  const states: Record<string, ThreadState> = { waits: "needsYou", runs: "working" };
  const recent = ["r1", "r2", "r3", "r4"].map((id, at) => thread(id, { lastActiveAt: `2026-0${9 - at}-01` }));
  const rows = spaceRows([thread("pinned", { pinned: true }), thread("waits"), thread("runs"), ...recent, thread("open", { lastActiveAt: "2026-01-01" })], [], (t) => states[t.id] ?? "recent").filter(
    (row): row is MateThread => row.kind === "thread",
  );
  const { shown, more } = spaceShown(rows, 4, "open");
  assert.deepEqual(
    shown.map((r) => r.thread.id),
    ["runs", "pinned", "waits", "r1", "open"],
  );
  assert.equal(more, 3);
  assert.deepEqual(spaceShown(rows, Infinity), { shown: rows, more: 0 });
});

test("the filters keep needs-you, working and pinned threads, and leave teammates out of them", () => {
  const states: Record<string, ThreadState> = { waits: "needsYou", runs: "working" };
  const rows = spaceRows([thread("waits"), thread("runs"), thread("pinned", { pinned: true }), thread("idle")], [mate("juno"), { ...mate("ada"), state: "working" } as Teammate], (t) => states[t.id] ?? "recent");
  const ids = (filter: SpaceFilter) => rows.filter((row) => passes(row, filter)).map(rowId);
  assert.deepEqual(ids("needsYou"), ["waits"]);
  assert.deepEqual(ids("working"), ["runs"]);
  assert.deepEqual(ids("pinned"), ["pinned"]);
  assert.deepEqual(ids("all"), ["runs", "pinned", "waits", "idle"]);
});

test("a teammate let go on another lands just before or after it", () => {
  const ids = ["a", "b", "c"];
  assert.deepEqual(reordered(ids, "c", "a", false), ["c", "a", "b"]);
  assert.deepEqual(reordered(ids, "a", "c", true), ["b", "c", "a"]);
  // Spaces follow the dragged order; one added since keeps its place after them.
  const spaces = ["/a", "/b", "/c", "/d"].map((workspaceDir) => ({ workspaceDir }));
  assert.deepEqual(
    spacesInOrder(spaces, ["/c", "/gone", "/a"]).map((s) => s.workspaceDir),
    ["/c", "/a", "/b", "/d"],
  );
  assert.deepEqual(reordered(ids, "a", "b", false), ["a", "b", "c"]);
  assert.deepEqual(reordered(ids, "a", "a", true), ids);
  assert.deepEqual(reordered(ids, "x", "a", true), ids);
});

test("idle threads leave out working, waiting, pinned, archived and the open thread", () => {
  const states: Record<string, ThreadState> = { waits: "needsYou", runs: "working" };
  const rows = spaceRows(
    [thread("quiet"), thread("waits"), thread("runs"), thread("pinned", { pinned: true }), thread("gone", { archivedAt: "2026-01-02" }), thread("open"), thread("bot", { fromTeammate: { id: "juno" } } as Partial<ThreadRecord>)],
    [mate("juno")],
    (t) => states[t.id] ?? "recent",
  );
  assert.deepEqual(idleThreads(rows, { current: "open" }).map((t) => t.id).sort(), ["bot", "quiet"]);
  assert.deepEqual(idleThreads(rows).map((t) => t.id).sort(), ["bot", "open", "quiet"]);
});

test("a parent is idle only with its whole subtree idle, and its sub-threads are never listed apart", () => {
  const states: Record<string, ThreadState> = { deepRuns: "working", deepWaits: "needsYou" };
  const rows = spaceRows(
    [
      thread("calm"),
      thread("calmSub", { parentId: "calm" }),
      thread("calmDeep", { parentId: "calmSub" }),
      thread("busy"),
      thread("busySub", { parentId: "busy" }),
      thread("deepRuns", { parentId: "busySub" }),
      thread("asks"),
      thread("deepWaits", { parentId: "asks" }),
      thread("holds"),
      thread("pinnedSub", { parentId: "holds", pinned: true }),
      thread("shows"),
      thread("openSub", { parentId: "shows" }),
    ],
    [],
    (t) => states[t.id] ?? "recent",
  );
  assert.deepEqual(idleThreads(rows, { current: "openSub" }).map((t) => t.id), ["calm"]);
});

test("a bot's idle threads are the ones it started, each closing with its whole idle subtree", () => {
  const bot = { fromTeammate: { id: "juno" } } as Partial<ThreadRecord>;
  const states: Record<string, ThreadState> = { leadRuns: "working" };
  const rows = spaceRows(
    [
      thread("mine", bot),
      thread("mineSub", { parentId: "mine" }),
      thread("mineDeep", { parentId: "mineSub" }),
      thread("leadRuns", bot),
      thread("idleSub", { parentId: "leadRuns" }),
      thread("theirs", { fromTeammate: { id: "ada" } } as Partial<ThreadRecord>),
      thread("operator"),
    ],
    [mate("juno"), mate("ada")],
    (t) => states[t.id] ?? "recent",
  );
  // mine goes with mineSub and mineDeep; idleSub stays under its working lead.
  assert.deepEqual(idleThreads(rows, { by: "juno" }).map((t) => t.id), ["mine"]);
  assert.deepEqual(idleThreads(rows, { by: "ada" }).map((t) => t.id), ["theirs"]);
  assert.deepEqual(idleThreads(rows, { by: "juno", current: "mineDeep" }), []);
});

test("space focus holds only while its space is listed and another is there to hide", () => {
  assert.equal(focusOf("b", ["a", "b", "c"]), "b");
  assert.equal(focusOf(null, ["a", "b"]), null);
  // The focused space removed: focus ends.
  assert.equal(focusOf("gone", ["a", "b"]), null);
  // One space left: there is nothing to hide, so no fold.
  assert.equal(focusOf("a", ["a"]), null);
});

test("space focus shows the focused space alone and hides the rest in the list's order", () => {
  const spaces = ["a", "b", "c", "d"].map((workspaceDir) => ({ workspaceDir }));
  const split = splitByFocus(spaces, "c");
  assert.deepEqual(split.shown.map((s) => s.workspaceDir), ["c"]);
  assert.deepEqual(split.hidden.map((s) => s.workspaceDir), ["a", "b", "d"]);
  // Left, every space is shown again in its order.
  const all = splitByFocus(spaces, null);
  assert.deepEqual(all.shown.map((s) => s.workspaceDir), ["a", "b", "c", "d"]);
  assert.deepEqual(all.hidden, []);
});

test("Cmd+arrow steps space focus through the list, wrapping at either end", () => {
  const dirs = ["a", "b", "c"];
  assert.equal(focusStepped("b", dirs, 1), "c");
  assert.equal(focusStepped("c", dirs, 1), "a");
  assert.equal(focusStepped("a", dirs, -1), "c");
  assert.equal(focusStepped("gone", dirs, 1), null);
});

test("space focus follows a hidden space opened from elsewhere, and holds otherwise", () => {
  const dirs = ["a", "b", "new"];
  assert.equal(focusFollowing("a", "new", dirs), "new");
  assert.equal(focusFollowing("a", "a", dirs), "a");
  assert.equal(focusFollowing("a", undefined, dirs), "a");
  // A space the list does not hold (not read yet) leaves focus where it is.
  assert.equal(focusFollowing("a", "elsewhere", dirs), "a");
  // Without focus there is nothing to follow.
  assert.equal(focusFollowing(null, "b", dirs), null);
});

test("a space's waiting count counts each waiting teammate, thread and sub-thread", () => {
  const states: Record<string, ThreadState> = { waits: "needsYou", subWaits: "needsYou", deepWaits: "needsYou" };
  const rows = spaceRows(
    [thread("waits"), thread("quiet"), thread("subWaits", { parentId: "quiet" }), thread("deepWaits", { parentId: "subWaits" }), thread("idle")],
    [{ ...mate("juno"), state: "needsYou" } as Teammate, mate("ada"), { ...mate("homer"), homeWaiting: 2 } as Teammate],
    (t) => states[t.id] ?? "recent",
  );
  // juno and homer, then waits, subWaits and deepWaits.
  assert.equal(spaceWaitCount(rows), 5);
  assert.equal(spaceWaitCount([]), 0);
  // The fold's count is the hidden spaces' counts summed.
  assert.equal([rows, [], rows].reduce((n, r) => n + spaceWaitCount(r), 0), 10);
});
