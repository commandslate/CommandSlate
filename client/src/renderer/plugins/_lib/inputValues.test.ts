import assert from "node:assert/strict";
import { test } from "node:test";

import {
  addTag,
  filterOptions,
  MAX_OPTIONS,
  moveHandle,
  numberLimits,
  rangeLimits,
  readNumber,
  readOptions,
  readPicked,
  readRange,
  readTags,
  snapNumber,
  stepNumber,
  tagSuggestions,
  togglePicked,
} from "./inputValues.ts";

test("options read from objects or bare strings, a missing label as the value, repeats and junk dropped", () => {
  assert.deepEqual(readOptions([{ label: "Staging", value: "stg" }, "prod", { value: 3 }, { value: "stg", label: "Again" }, { label: "No value" }, null, 7, ["x"]]), [
    { label: "Staging", value: "stg" },
    { label: "prod", value: "prod" },
    { label: "3", value: "3" },
  ]);
  for (const bad of [undefined, null, "a,b", { a: 1 }]) assert.deepEqual(readOptions(bad), []);
  assert.equal(readOptions(Array.from({ length: MAX_OPTIONS + 10 }, (_, i) => `o${i}`)).length, MAX_OPTIONS);
});

test("options filter by label or value, ignoring case and spaces", () => {
  const options = [
    { label: "Europe (Frankfurt)", value: "eu-central-1" },
    { label: "US East", value: "us-east-1" },
  ];
  assert.deepEqual(filterOptions(options, "  frank "), [options[0]]);
  assert.deepEqual(filterOptions(options, "EAST-1"), [options[1]]);
  assert.deepEqual(filterOptions(options, ""), options);
  assert.deepEqual(filterOptions(options, "mars"), []);
});

test("picked values read from a string or a list; toggling keeps the options' order", () => {
  assert.deepEqual(readPicked("a"), ["a"]);
  assert.deepEqual(readPicked(""), []);
  assert.deepEqual(readPicked(["a", 1, "b", "a"]), ["a", "b"]);
  assert.deepEqual(readPicked(null), []);
  const options = ["a", "b", "c"].map((v) => ({ label: v, value: v }));
  assert.deepEqual(togglePicked(["c"], "a", options), ["a", "c"]);
  assert.deepEqual(togglePicked(["a", "c"], "a", options), ["c"]);
  assert.deepEqual(togglePicked(["gone"], "b", options), ["b", "gone"]);
});

test("numbers read from numbers or numeric text only", () => {
  assert.equal(readNumber(3), 3);
  assert.equal(readNumber(" 2.5 "), 2.5);
  for (const bad of ["", "x", NaN, Infinity, null, undefined, [1]]) assert.equal(readNumber(bad), null, String(bad));
});

test("stepper limits come in order, with a step above zero", () => {
  assert.deepEqual(numberLimits(10, 0, 2), { min: 0, max: 10, step: 2 });
  assert.deepEqual(numberLimits(undefined, undefined, 0), { min: null, max: null, step: 1 });
  assert.deepEqual(numberLimits("1", "x", -3), { min: 1, max: null, step: 1 });
});

test("a step adds without float noise, lands on the grid from min and stops at the limits", () => {
  const tenths = numberLimits(0, 1, 0.1);
  assert.equal(stepNumber(0.2, 1, tenths), 0.3);
  assert.equal(stepNumber(0.7, 1, tenths), 0.8);
  assert.equal(stepNumber(1, 1, tenths), 1);
  assert.equal(stepNumber(0, -1, tenths), 0);
  // Off the grid, the step lands back on it.
  const fives = numberLimits(1, 100, 5);
  assert.equal(stepNumber(3, 1, fives), 6);
  assert.equal(stepNumber(98, 1, fives), 100);
  // Nothing yet starts at min, else 0 held to the limits.
  assert.equal(stepNumber(null, 1, fives), 1);
  assert.equal(stepNumber(null, -1, numberLimits(undefined, undefined, 1)), 0);
  assert.equal(stepNumber(null, 1, numberLimits(undefined, -5, 1)), -5);
  // No limits: it runs on.
  assert.equal(stepNumber(-1, -1, numberLimits(undefined, undefined, 1)), -2);
  assert.equal(snapNumber(0.30000000000000004, tenths), 0.3);
  assert.equal(snapNumber(1.0e-7, numberLimits(0, 1, 1e-7)), 1e-7);
});

test("tags read trimmed, with empties and repeats (ignoring case) dropped", () => {
  assert.deepEqual(readTags([" infra ", "Infra", "", "docs", 3, null]), ["infra", "docs"]);
  assert.deepEqual(readTags("infra"), []);
});

test("a tag is added once, spelled as its suggestion, and only a suggestion when free tags are off", () => {
  const rules = { suggestions: ["Security", "Performance"], allowCustom: true, max: 3 };
  assert.deepEqual(addTag(["docs"], " security ", rules), ["docs", "Security"]);
  assert.deepEqual(addTag(["docs"], "flaky", rules), ["docs", "flaky"]);
  assert.equal(addTag(["docs"], "DOCS", rules), null);
  assert.equal(addTag(["docs"], "   ", rules), null);
  assert.equal(addTag(["a", "b", "c"], "d", rules), null);
  assert.equal(addTag([], "x".repeat(101), rules), null);
  const closed = { ...rules, allowCustom: false };
  assert.equal(addTag([], "flaky", closed), null);
  assert.deepEqual(addTag([], "performance", closed), ["Performance"]);
});

test("suggestions offered hold the query and are not tags yet", () => {
  assert.deepEqual(tagSuggestions(["Security", "Performance", "Docs"], ["docs"], ""), ["Security", "Performance"]);
  assert.deepEqual(tagSuggestions(["Security", "Performance", "Docs"], [], "perf"), ["Performance"]);
});

test("a range slider's value reads as two numbers in order, on the grid and inside the limits", () => {
  const limits = rangeLimits(0, 100, 5);
  assert.deepEqual(readRange([20, 80], limits), [20, 80]);
  assert.deepEqual(readRange([80, 20], limits), [20, 80]);
  assert.deepEqual(readRange([-10, 140], limits), [0, 100]);
  assert.deepEqual(readRange([22, 78], limits), [20, 80]);
  assert.deepEqual(readRange(["10", 30], limits), [10, 30]);
  for (const bad of [undefined, 50, [1], [1, 2, 3], "10-20"]) assert.deepEqual(readRange(bad, limits), [0, 100], String(bad));
  assert.deepEqual(readRange([null, 40], limits), [0, 40]);
});

test("range limits are always a span, max past min, a step no wider than it", () => {
  assert.deepEqual(rangeLimits(undefined, undefined, undefined), { min: 0, max: 100, step: 1 });
  assert.deepEqual(rangeLimits(100, 0, 10), { min: 0, max: 100, step: 10 });
  assert.deepEqual(rangeLimits(5, 5, 10), { min: 5, max: 6, step: 1 });
});

test("a handle moves on the grid and never past the other", () => {
  const limits = rangeLimits(0, 100, 10);
  assert.deepEqual(moveHandle([20, 60], 0, 41, limits), [40, 60]);
  assert.deepEqual(moveHandle([20, 60], 0, 90, limits), [60, 60]);
  assert.deepEqual(moveHandle([20, 60], 1, 5, limits), [20, 20]);
  assert.deepEqual(moveHandle([20, 60], 1, 500, limits), [20, 100]);
  assert.deepEqual(moveHandle([20, 60], 0, -30, limits), [0, 60]);
});
