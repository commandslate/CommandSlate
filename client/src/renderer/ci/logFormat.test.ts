import assert from "node:assert/strict";
import { test } from "node:test";

import { formatLogLine, parseLog, readAnsi } from "./logFormat.ts";

const ESC = "\u001b";

test("a line without colour codes is its own plain text", () => {
  assert.deepEqual(readAnsi("plain words"), { plain: "plain words", spans: [{ text: "plain words" }], coloured: false });
});

test("colour codes become coloured runs and leave plain text behind", () => {
  const read = readAnsi(`${ESC}[32mok${ESC}[0m then ${ESC}[1;91mboom${ESC}[39m!`);
  assert.equal(read.plain, "ok then boom!");
  assert.equal(read.coloured, true);
  assert.deepEqual(read.spans, [{ text: "ok", ansi: 2 }, { text: " then " }, { text: "boom", ansi: 9, bold: true }, { text: "!", bold: true }]);
});

test("256-colour codes keep only the first sixteen; true colour and other sequences are dropped", () => {
  assert.deepEqual(readAnsi(`${ESC}[38;5;3mwarn${ESC}[38;5;200mpink${ESC}[38;2;1;2;3mrgb${ESC}[0K`).spans, [{ text: "warn", ansi: 3 }, { text: "pink" }, { text: "rgb" }]);
});

test("a coloured line keeps the job's colours and is still classed by its text", () => {
  const line = formatLogLine(`${ESC}[31merror: could not compile${ESC}[0m`);
  assert.equal(line.kind, "error");
  assert.deepEqual(line.spans, [{ text: "error: could not compile", ansi: 1 }]);
});

test("an endgroup closes its group quietly, not as a new step", () => {
  assert.equal(formatLogLine("##[endgroup]").kind, "muted");
  assert.equal(formatLogLine("##[group]Run npm test").kind, "step");
});

test("each step heads a section of the lines under it, to the next step", () => {
  const { lines, sections } = parseLog(["before", "# test / Set up", "a", "b", "# test / Run tests", "c"].join("\n"));
  assert.deepEqual(
    lines.map((l) => l.n),
    [1, 2, 3, 4, 5, 6],
  );
  assert.deepEqual(sections, [
    { start: 1, end: 3 },
    { start: 4, end: 5 },
  ]);
  assert.equal(lines[0]!.section, undefined, "a line before the first step is in none");
  assert.equal(lines[1]!.opens, 0);
  assert.deepEqual([lines[2]!.section, lines[3]!.section, lines[5]!.section], [0, 0, 1]);
});

test("a group ends at its endgroup, and a header with nothing under it folds nothing", () => {
  const { lines, sections } = parseLog(["##[group]Install", "x", "##[endgroup]", "after", "# lonely"].join("\n"));
  assert.deepEqual(sections, [{ start: 0, end: 2 }]);
  assert.equal(lines[3]!.section, undefined);
  assert.equal(lines[4]!.opens, undefined);
});
