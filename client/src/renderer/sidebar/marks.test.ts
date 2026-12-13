import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";

import { clearMarks, markClick, markedIds, setDrawnOrder } from "./marks.ts";

const plain = { shiftKey: false, metaKey: false, ctrlKey: false };
const meta = { ...plain, metaKey: true };
const shift = { ...plain, shiftKey: true };

beforeEach(() => {
  clearMarks();
  setDrawnOrder(["a", "b", "c", "d", "e"]);
});

test("a plain click marks nothing and lets the row open", () => {
  assert.equal(markClick(plain, "b", null), false);
  assert.deepEqual(markedIds(), []);
});

test("the first Cmd-click takes the open thread along", () => {
  assert.equal(markClick(meta, "c", "a"), true);
  assert.deepEqual(markedIds(), ["a", "c"]);
  markClick(meta, "a", "a");
  assert.deepEqual(markedIds(), ["c"]);
});

test("Shift-click takes the range from the open thread, in drawn order", () => {
  markClick(shift, "d", "b");
  assert.deepEqual(markedIds(), ["b", "c", "d"]);
  // A second Shift-click keeps the anchor and moves the far end.
  markClick(shift, "a", "b");
  assert.deepEqual(markedIds(), ["a", "b"]);
});

test("a plain click clears the marks", () => {
  markClick(shift, "c", "a");
  markClick(plain, "e", "a");
  assert.deepEqual(markedIds(), []);
});

test("marks on rows that leave the list drop", () => {
  markClick(shift, "c", "a");
  setDrawnOrder(["a", "c", "d"]);
  assert.deepEqual(markedIds(), ["a", "c"]);
});
