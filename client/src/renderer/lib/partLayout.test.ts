import assert from "node:assert/strict";
import { test } from "node:test";

import { movedPart, partsOff, sameLines, storedLines, type PartLine } from "./partLayout.ts";

const ALL = ["a", "b", "c", "d"] as const;
type Part = (typeof ALL)[number];
const RULES = { required: "a" as Part, maxLines: 2 };
const lines = (): PartLine<Part>[] => [{ start: ["a", "b"], end: ["c"] }];

test("stored lines drop unknown and repeated parts and empty lines, and fold lines past the most allowed into the last", () => {
  assert.deepEqual(storedLines([{ start: ["a", "x", "a"], end: ["b"] }, { start: [] }, { start: ["b", "c"] }, { end: ["d"] }], ALL, 2), [
    { start: ["a"], end: ["b"] },
    { start: ["c"], end: ["d"] },
  ]);
  for (const raw of [undefined, "a", {}, [], [{ start: ["x"] }]]) assert.equal(storedLines(raw, ALL, 2), null);
});

test("the parts off a layout come in the order they are listed", () => {
  assert.deepEqual(partsOff(ALL, [{ start: ["c"], end: ["a"] }]), ["b", "d"]);
});

test("a part moves along its side, across to the other, and on from off the layout", () => {
  assert.deepEqual(movedPart(lines(), "a", { line: 0, side: "start", at: 0 }, { line: 0, side: "start", at: 2 }, RULES), [{ start: ["b", "a"], end: ["c"] }]);
  assert.deepEqual(movedPart(lines(), "b", { line: 0, side: "start", at: 1 }, { line: 0, side: "end", at: 0 }, RULES), [{ start: ["a"], end: ["b", "c"] }]);
  assert.deepEqual(movedPart(lines(), "d", null, { line: 0, side: "end", at: 1 }, RULES), [{ start: ["a", "b"], end: ["c", "d"] }]);
});

test("a part takes a line of its own, and a line left empty goes", () => {
  const two = movedPart(lines(), "c", { line: 0, side: "end", at: 0 }, { newLine: 1, side: "start" }, RULES);
  assert.deepEqual(two, [
    { start: ["a", "b"], end: [] },
    { start: ["c"], end: [] },
  ]);
  assert.ok(sameLines(movedPart(two, "c", { line: 1, side: "start", at: 0 }, null, RULES), [{ start: ["a", "b"], end: [] }]));
});

test("the required part stays on, and a line too many is refused", () => {
  const one = lines();
  assert.equal(movedPart(one, "a", { line: 0, side: "start", at: 0 }, null, RULES), one);
  const two = movedPart(one, "c", { line: 0, side: "end", at: 0 }, { newLine: 0, side: "start" }, RULES);
  assert.equal(movedPart(two, "d", null, { newLine: 2, side: "start" }, RULES), two);
});
