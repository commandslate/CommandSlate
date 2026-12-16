import assert from "node:assert/strict";
import { test } from "node:test";

import type { ThreadRecord } from "../../engine/wire.ts";
import { archiveGroups } from "./archiveGroups.ts";
import { archivedThreads, nestThreads, subtreeOf } from "./threadGroups.ts";

const thread = (id: string, extra: Partial<ThreadRecord> = {}): ThreadRecord => ({ id, title: id, createdAt: "2026-01-01", ...extra }) as ThreadRecord;
const ids = (list: ThreadRecord[] | undefined) => (list ?? []).map((t) => t.id);
const ARCHIVED = { archivedAt: "2026-02-01T10:00:00Z" };

test("sub-threads nest under their parent at any depth, in the order they were started", () => {
  const { top, subThreads } = nestThreads([
    thread("lead"),
    thread("late", { parentId: "lead", createdAt: "2026-01-03" }),
    thread("early", { parentId: "lead", createdAt: "2026-01-02" }),
    thread("deep", { parentId: "early" }),
    thread("orphan", { parentId: "gone" }),
  ]);
  assert.deepEqual(ids(top), ["lead", "orphan"], "one whose parent is gone stays a row");
  assert.deepEqual(ids(subThreads.get("lead")), ["early", "late"]);
  assert.deepEqual(ids(subThreads.get("early")), ["deep"]);
  assert.deepEqual(ids(subtreeOf("lead", subThreads)), ["early", "deep", "late"]);
});

test("a sub-thread archived alone leaves its open parent for the Archive, its own sub-threads with it", () => {
  const { top, subThreads } = nestThreads([
    thread("lead"),
    thread("open", { parentId: "lead" }),
    thread("done", { ...ARCHIVED, parentId: "lead" }),
    thread("doneToo", { ...ARCHIVED, parentId: "done" }),
  ]);
  assert.deepEqual(ids(top), ["lead", "done"]);
  assert.deepEqual(ids(subThreads.get("lead")), ["open"], "the list no longer draws it under its parent");
  assert.deepEqual(ids(archivedThreads(top)), ["done"]);
  assert.deepEqual(ids(subtreeOf("done", subThreads)), ["doneToo"]);
});

test("an archived parent takes its subtree to the Archive; an open sub-thread of one stands as a row until restored", () => {
  const { top, subThreads } = nestThreads([
    thread("lead", ARCHIVED),
    thread("sub", { ...ARCHIVED, parentId: "lead" }),
    thread("subsub", { ...ARCHIVED, parentId: "sub" }),
    thread("open", { parentId: "lead" }),
  ]);
  assert.deepEqual(ids(archivedThreads(top)), ["lead"]);
  assert.deepEqual(ids(subtreeOf("lead", subThreads)), ["sub", "subsub"]);
  assert.deepEqual(ids(top.filter((t) => !t.archivedAt)), ["open"]);
});

test("parents that loop leave each thread a row of its own", () => {
  const { top, subThreads } = nestThreads([thread("a", { parentId: "b" }), thread("b", { parentId: "a" })]);
  assert.deepEqual(ids(top), ["a", "b"]);
  assert.equal(subThreads.size, 0);
});

test("the Archive's search finds a parent by a sub-thread under it", () => {
  const all = [thread("Checkout", ARCHIVED), thread("Payment form", { ...ARCHIVED, parentId: "Checkout" }), thread("Logging", ARCHIVED)];
  const { top, subThreads } = nestThreads(all);
  const found = archiveGroups(archivedThreads(top), "payment", new Date("2026-02-02T10:00:00Z"), subThreads);
  assert.deepEqual(found.flatMap((g) => ids(g.threads)), ["Checkout"]);
});
