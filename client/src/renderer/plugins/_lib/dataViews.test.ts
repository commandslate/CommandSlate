import assert from "node:assert/strict";
import { test } from "node:test";

import {
  allState,
  branchIds,
  clampPage,
  columnCards,
  compareCells,
  dropCarry,
  moveCard,
  moveItem,
  nextSort,
  pageCount,
  pageOf,
  placeOf,
  rowKeyOf,
  selectionOf,
  sortedIndexes,
  stepCarry,
  stepPlace,
  toggleAll,
  toggleSelection,
  treeOf,
  visibleNodes,
} from "./dataViews.ts";

const ROWS = [
  { id: "a", name: "item 10", n: 3, done: true },
  { id: "b", name: "item 2", n: 12, done: false },
  { id: "c", name: "Item 1", n: null, done: true },
  { id: "d", name: "", n: 3, done: false },
  { id: "e", name: "item 2", n: -1 },
];

test("a table sorts numbers by value and text with its digits as numbers", () => {
  assert.deepEqual(sortedIndexes(ROWS, "n", "ascending"), [4, 0, 3, 1, 2]);
  assert.deepEqual(sortedIndexes(ROWS, "n", "descending"), [1, 0, 3, 4, 2]);
  assert.deepEqual(sortedIndexes(ROWS, "name", "ascending"), [2, 1, 4, 0, 3]);
});

test("a sort is stable and keeps empty cells last both ways", () => {
  // Rows 0 and 3 tie on n, and keep the plugin's order whichever way.
  const down = sortedIndexes(ROWS, "n", "descending");
  assert.ok(down.indexOf(0) < down.indexOf(3));
  assert.equal(down.at(-1), 2);
  // Row 3's empty name stays last ascending and descending.
  assert.equal(sortedIndexes(ROWS, "name", "descending").at(-1), 3);
  // Rows 1 and 4 tie on name, in the plugin's order.
  const byName = sortedIndexes(ROWS, "name", "descending");
  assert.ok(byName.indexOf(1) < byName.indexOf(4));
});

test("no sort key keeps the plugin's order, and a missing column is a tie", () => {
  assert.deepEqual(sortedIndexes(ROWS, null, "ascending"), [0, 1, 2, 3, 4]);
  assert.deepEqual(sortedIndexes(ROWS, "nope", "descending"), [0, 1, 2, 3, 4]);
});

test("cells of mixed kinds compare without throwing", () => {
  assert.equal(compareCells(false, true) < 0, true);
  assert.equal(compareCells(undefined, null), 0);
  assert.equal(compareCells("", 1) > 0, true);
  assert.equal(compareCells(2, "10") < 0, true);
  assert.equal(compareCells({ a: 1 }, [1]) !== undefined, true);
});

test("a header cycles ascending, descending, then the plugin's order", () => {
  const a = nextSort(null, "n");
  assert.deepEqual(a, { key: "n", direction: "ascending" });
  const b = nextSort(a, "n");
  assert.deepEqual(b, { key: "n", direction: "descending" });
  assert.equal(nextSort(b, "n"), null);
  assert.deepEqual(nextSort(b, "name"), { key: "name", direction: "ascending" });
});

test("pages split the rows, and a page past the end is held to the last", () => {
  const order = Array.from({ length: 23 }, (_, i) => i);
  assert.equal(pageCount(23, 10), 3);
  assert.equal(pageCount(0, 10), 1);
  assert.equal(pageCount(20, 10), 2);
  assert.deepEqual(pageOf(order, 0, 10), [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
  assert.deepEqual(pageOf(order, 2, 10), [20, 21, 22]);
  assert.deepEqual(pageOf(order, 7, 10), [20, 21, 22]);
  assert.deepEqual(pageOf(order, -1, 10), order.slice(0, 10));
  assert.deepEqual(pageOf(order, 3, undefined), order);
  assert.equal(clampPage(5, 23, 10), 2);
  assert.equal(clampPage(1, 0, 10), 0);
});

test("paging follows the sort", () => {
  const order = sortedIndexes(ROWS, "n", "ascending");
  assert.deepEqual(pageOf(order, 0, 2), [4, 0]);
  assert.deepEqual(pageOf(order, 2, 2), [2]);
});

test("a row's key is its key field, or its place when that is missing", () => {
  assert.equal(rowKeyOf({ id: "x" }, 4, "id"), "x");
  assert.equal(rowKeyOf({ id: 7 }, 4, "id"), "7");
  assert.equal(rowKeyOf({ id: { nested: 1 } }, 4, "id"), "4");
  assert.equal(rowKeyOf(undefined, 2, "id"), "2");
  assert.equal(rowKeyOf({ sha: "abc" }, 0, "sha"), "abc");
});

test("single selection replaces, multiple toggles", () => {
  assert.deepEqual(toggleSelection(["a"], "b", "single"), ["b"]);
  assert.deepEqual(toggleSelection(["b"], "b", "single"), ["b"]);
  assert.deepEqual(toggleSelection(["a"], "b", "multiple"), ["a", "b"]);
  assert.deepEqual(toggleSelection(["a", "b"], "a", "multiple"), ["b"]);
});

test("the header box ticks the page, then clears it, leaving other pages alone", () => {
  assert.deepEqual(toggleAll(["z"], ["a", "b"]), ["z", "a", "b"]);
  assert.deepEqual(toggleAll(["a", "z"], ["a", "b"]), ["a", "z", "b"]);
  assert.deepEqual(toggleAll(["a", "b", "z"], ["a", "b"]), ["z"]);
  assert.equal(allState([], ["a"]), false);
  assert.equal(allState(["a"], ["a", "b"]), "mixed");
  assert.equal(allState(["b", "a"], ["a", "b"]), true);
});

test("a bound selection reads as a list of keys", () => {
  assert.deepEqual(selectionOf(["a", 2, null, {}]), ["a", "2"]);
  assert.deepEqual(selectionOf("a"), ["a"]);
  assert.deepEqual(selectionOf(undefined), []);
});

test("an item moves to its new place and the rest keep their order", () => {
  const list = ["a", "b", "c", "d"];
  assert.deepEqual(moveItem(list, 0, 2), ["b", "c", "a", "d"]);
  assert.deepEqual(moveItem(list, 3, 0), ["d", "a", "b", "c"]);
  assert.deepEqual(moveItem(list, 1, 1), list);
  assert.deepEqual(moveItem(list, -1, 2), list);
  assert.deepEqual(moveItem(list, 1, 9), list);
  // Never the same list, so a write is always a new value.
  assert.notEqual(moveItem(list, 1, 1), list);
});

test("a keyboard carry down by two drops the item third, where it was drawn", () => {
  const list = ["Bump", "Notes", "Tag", "Post"];
  let carry = { from: 0, at: 0 };
  carry = stepCarry(carry, 1, list.length);
  carry = stepCarry(carry, 1, list.length);
  assert.deepEqual(carry, { from: 0, at: 2 });
  // What is drawn while carried and what the drop writes are the same list.
  assert.deepEqual(dropCarry(list, carry), ["Notes", "Tag", "Bump", "Post"]);
  assert.deepEqual(dropCarry(list, carry), moveItem(list, carry.from, carry.at));
  // The carry stops at the ends, and back to its start writes the list unchanged.
  assert.deepEqual(stepCarry({ from: 3, at: 3 }, 1, 4), { from: 3, at: 3 });
  assert.deepEqual(stepCarry({ from: 0, at: 0 }, -1, 4), { from: 0, at: 0 });
  assert.deepEqual(dropCarry(list, { from: 1, at: 1 }), list);
});

const CARDS = [
  { id: "1", title: "Login", column: "todo" },
  { id: "2", title: "Logout", column: "doing" },
  { id: "3", title: "Signup", column: "todo" },
  { id: "4", title: "Reset", column: "todo" },
  { id: "5", title: "Audit", column: "done" },
];

test("a card's place is its column and its position among that column's cards", () => {
  assert.deepEqual(columnCards(CARDS, "todo", "column"), [0, 2, 3]);
  assert.deepEqual(placeOf(CARDS, 3, "column"), { column: "todo", position: 2 });
});

test("a card moves to another column at a position, and its column field follows", () => {
  const moved = moveCard(CARDS, 2, { column: "doing", position: 0 }, "column")!;
  assert.deepEqual(
    moved.cards.map((c) => `${c.id}:${c.column}`),
    ["1:todo", "3:doing", "2:doing", "4:todo", "5:done"],
  );
  assert.deepEqual(moved.from, { column: "todo", position: 1 });
  assert.deepEqual(moved.to, { column: "doing", position: 0 });
  // The plugin's card object is copied, never changed in place.
  assert.equal(CARDS[2].column, "todo");
});

test("a card moved past a column's end goes after its last card, and into an empty column at the end", () => {
  const end = moveCard(CARDS, 0, { column: "doing", position: 9 }, "column")!;
  assert.deepEqual(end.to, { column: "doing", position: 1 });
  assert.deepEqual(
    end.cards.map((c) => c.id),
    ["2", "1", "3", "4", "5"],
  );
  const empty = moveCard(CARDS, 1, { column: "later", position: 0 }, "column")!;
  assert.deepEqual(
    empty.cards.map((c) => `${c.id}:${c.column}`),
    ["1:todo", "3:todo", "4:todo", "5:done", "2:later"],
  );
});

test("a card reorders within its own column", () => {
  const down = moveCard(CARDS, 0, { column: "todo", position: 2 }, "column")!;
  assert.deepEqual(
    columnCards(down.cards, "todo", "column").map((i) => down.cards[i].id),
    ["3", "4", "1"],
  );
  const up = moveCard(CARDS, 3, { column: "todo", position: 0 }, "column")!;
  assert.deepEqual(
    columnCards(up.cards, "todo", "column").map((i) => up.cards[i].id),
    ["4", "1", "3"],
  );
});

test("a move to where the card already is, or of no card, is nothing", () => {
  assert.equal(moveCard(CARDS, 2, { column: "todo", position: 1 }, "column"), null);
  assert.equal(moveCard(CARDS, 9, { column: "todo", position: 0 }, "column"), null);
});

test("the keyboard carries a card up, down and across columns, and stops at the edges", () => {
  const columns = ["todo", "doing", "done"];
  const size = (c: string) => columnCards(CARDS, c, "column").length;
  assert.deepEqual(stepPlace({ column: "todo", position: 1 }, "up", columns, size), { column: "todo", position: 0 });
  assert.equal(stepPlace({ column: "todo", position: 0 }, "up", columns, size), null);
  assert.equal(stepPlace({ column: "todo", position: 2 }, "down", columns, size), null);
  assert.deepEqual(stepPlace({ column: "todo", position: 2 }, "right", columns, size), { column: "doing", position: 1 });
  assert.equal(stepPlace({ column: "todo", position: 0 }, "left", columns, size), null);
  assert.equal(stepPlace({ column: "done", position: 0 }, "right", columns, size), null);
  assert.equal(stepPlace({ column: "nowhere", position: 0 }, "left", columns, size), null);
});

test("a tree keeps each node's path, ids by place when missing, and shows open branches only", () => {
  const roots = treeOf([
    { id: "src", label: "src", children: [{ id: "app", label: "app.ts" }, { label: "lib", children: [{ id: "x", label: "x.ts" }] }] },
    "not a node",
    { id: 5, label: "README.md" },
  ]);
  assert.deepEqual(
    roots.map((n) => n.id),
    ["src", "5"],
  );
  const lib = roots[0].children[1];
  assert.equal(lib.id, "0.children.1");
  assert.deepEqual(lib.children[0].path, [0, "children", 1, "children", 0]);
  assert.equal(lib.children[0].parent, lib);
  assert.deepEqual(
    visibleNodes(roots, new Set()).map((n) => n.id),
    ["src", "5"],
  );
  assert.deepEqual(
    visibleNodes(roots, new Set(["src"])).map((n) => n.id),
    ["src", "app", "0.children.1", "5"],
  );
  assert.deepEqual(branchIds(roots), ["src", "0.children.1"]);
  assert.deepEqual(treeOf("nope"), []);
});
