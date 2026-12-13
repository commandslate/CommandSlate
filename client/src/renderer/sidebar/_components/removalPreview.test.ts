import assert from "node:assert/strict";
import { test } from "node:test";

import type { ThreadRecord } from "../../../engine/wire.ts";
import { descendantsOf, mergeRemovals, previewFromRecords } from "./removalPreview.ts";

const thread = (id: string, parentId?: string): ThreadRecord => ({ id, title: id, createdAt: "2026-01-01", ...(parentId ? { parentId } : {}) }) as ThreadRecord;
const tree = [thread("a"), thread("b", "a"), thread("c", "b"), thread("d", "a"), thread("other")];

test("descendants run at every depth, parents first, with their depth", () => {
  assert.deepEqual(descendantsOf(tree, "a").map((s) => [s.id, s.depth, s.parentId]), [["b", 1, "a"], ["d", 1, "a"], ["c", 2, "b"]]);
  assert.deepEqual(descendantsOf(tree, "other"), []);
});

test("a parent cycle in the records ends", () => {
  assert.deepEqual(descendantsOf([thread("x", "y"), thread("y", "x")], "x").map((s) => s.id), ["y"]);
});

test("a selection counts a sub-thread once, and not when its ancestor is selected too", () => {
  const selected = [tree[0]!, tree[1]!];
  const r = mergeRemovals(selected, selected.map((t) => previewFromRecords(tree, t.id)));
  assert.deepEqual(r.subThreads.map((s) => s.id), ["d", "c"], "b is selected, so it is not also a sub-thread");
  assert.equal(r.counted, true);
});

test("unmerged work is listed once per thread, the closed one's own included", () => {
  const work = [{ repo: "app", branch: "f", ahead: 2, dirty: false }];
  const a = { threadId: "a", unmerged: work, subThreads: [{ id: "b", title: "b", parentId: "a", depth: 1, unmerged: [{ repo: "app", branch: "g", ahead: 0, dirty: true }] }] };
  const b = { threadId: "b", unmerged: [], subThreads: [] };
  const r = mergeRemovals([tree[0]!, tree[1]!], [a, b]);
  assert.deepEqual(r.holders.map((h) => h.id), ["a", "b"]);
  assert.equal(r.holders[0]!.title, "a");
  assert.equal(r.subThreads.length, 0);
  assert.equal(r.counted, false);
});
