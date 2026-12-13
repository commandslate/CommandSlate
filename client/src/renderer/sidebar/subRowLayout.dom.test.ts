import "../test/dom.ts";

import assert from "node:assert/strict";
import { test } from "node:test";

import { DEFAULT_ROW_LAYOUT, DEFAULT_SUB_ROW_LAYOUT, presetOf, rowLayoutOf, storedSubRowLayout, subPresetOf, subRowLayoutOf, subRowLines } from "./rowLayout.ts";

test("nothing stored is the simple layout, its second line on the open sub-thread alone", () => {
  assert.deepEqual(subRowLayoutOf(undefined), DEFAULT_SUB_ROW_LAYOUT);
  assert.equal(subPresetOf(DEFAULT_SUB_ROW_LAYOUT), "simple");
  assert.equal(DEFAULT_SUB_ROW_LAYOUT.detail, "open");
});

test("a stored sub-thread layout keeps its title and drops what it does not know", () => {
  const read = subRowLayoutOf({ lines: [{ start: ["branch", "nonsense"], end: ["diff"] }], detail: "always" });
  assert.deepEqual(read.lines, [{ start: ["title", "branch"], end: ["diff"] }]);
  assert.equal(read.detail, "always");
  assert.equal(subRowLayoutOf({ lines: [], detail: "sometimes" }).detail, "open");
});

test("a closed sub-thread draws only its title's line unless every line always shows", () => {
  const layout = subRowLayoutOf({ lines: [{ start: ["state"], end: [] }, { start: ["provider", "title"], end: [] }] });
  assert.deepEqual(subRowLines(layout, false).lines, [{ start: ["provider", "title"], end: [] }]);
  assert.equal(subRowLines(layout, true).lines.length, 2);
  assert.equal(subRowLines({ ...layout, detail: "always" }, false).lines.length, 2);
});

test("the default is stored as nothing", () => {
  assert.equal(storedSubRowLayout(DEFAULT_SUB_ROW_LAYOUT), null);
  assert.notEqual(storedSubRowLayout({ ...DEFAULT_SUB_ROW_LAYOUT, detail: "always" }), null);
});

test("a working spinner and the asleep moon are one part, at the row's bottom right by default", () => {
  const last = DEFAULT_ROW_LAYOUT.lines[DEFAULT_ROW_LAYOUT.lines.length - 1]!;
  assert.equal(last.end[last.end.length - 1], "agentState");
  assert.equal(presetOf(DEFAULT_ROW_LAYOUT), "standard");
});

test("a layout stored with the old asleep part reads it as the agent state, where it was", () => {
  const read = rowLayoutOf({ v: 2, lines: [{ start: ["title"], end: ["asleep", "diff"] }] });
  assert.deepEqual(read.lines, [{ start: ["title"], end: ["agentState", "diff"] }]);
  assert.deepEqual(subRowLayoutOf({ lines: [{ start: ["title"], end: ["asleep"] }] }).lines, [{ start: ["title"], end: ["agentState"] }]);
});
