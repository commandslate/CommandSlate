import assert from "node:assert/strict";
import { test } from "node:test";

import { chartModel, labelStride, niceScale, pieSlices, smoothPath, stack, valueFormat } from "./chart.ts";

const series = [{ key: "ok", label: "Succeeded" }, { key: "failed" }];

test("rows that hold nothing to plot are no chart, not a throw", () => {
  for (const data of [undefined, null, "rows", 5, {}, [], [1, 2], [{ day: "Mon" }], [{ day: "Mon", ok: "n/a" }]]) {
    assert.equal(chartModel(data, "day", series), null, JSON.stringify(data));
  }
});

test("a value that is not a number is a gap, and numeric text counts", () => {
  const model = chartModel([{ day: "Mon", ok: 3, failed: "1" }, { day: "Tue", ok: null }, null, { day: 7, ok: "x", failed: Infinity }], "day", series)!;
  assert.deepEqual(model.labels, ["Mon", "Tue", "7"]);
  assert.deepEqual(model.values, [
    [3, null, null],
    [1, null, null],
  ]);
  assert.deepEqual(
    model.series.map((s) => s.label),
    ["Succeeded", "failed"],
  );
});

test("past eight series the rest are not drawn, so no ninth colour is made", () => {
  const many = Array.from({ length: 12 }, (_, i) => ({ key: `k${i}` }));
  assert.equal(chartModel([{ x: "a", k0: 1 }], "x", many)!.series.length, 8);
});

test("stacks grow up from zero for positives and down for negatives", () => {
  assert.deepEqual(stack([[2, -1], [3, -2]]), [
    [{ low: 0, high: 2 }, { low: -1, high: 0 }],
    [{ low: 2, high: 5 }, { low: -3, high: -1 }],
  ]);
});

test("the value axis holds zero and steps in round numbers", () => {
  assert.deepEqual(niceScale(3, 97), { min: 0, max: 100, ticks: [0, 25, 50, 75, 100] });
  const mixed = niceScale(-12, 30);
  assert.ok(mixed.min <= -12 && mixed.max >= 30 && mixed.ticks.includes(0), JSON.stringify(mixed));
  const steps = mixed.ticks.slice(1).map((t, i) => t - mixed.ticks[i]);
  assert.ok(steps.every((s) => s === steps[0]), JSON.stringify(mixed));
  assert.deepEqual(niceScale(0, 0).ticks.at(0), 0);
  assert.deepEqual(niceScale(0, 1, 4, true).ticks, [0, 1], "whole counts step by whole numbers");
  assert.deepEqual(niceScale(0, 6, 4, true).ticks, [0, 2, 4, 6]);
  assert.ok(niceScale(0.001, 0.004).ticks.every((t) => Number.isFinite(t)));
});

test("a pie keeps the positive slices in the rows' order, folding the smallest into Other past eight", () => {
  const labels = Array.from({ length: 10 }, (_, i) => `s${i}`);
  const values = [5, 1, 9, 2, 3, 4, 6, 7, 8, -3];
  const slices = pieSlices(labels, values, "Other");
  assert.equal(slices.length, 8);
  assert.deepEqual(
    slices.map((s) => s.label),
    ["s0", "s2", "s4", "s5", "s6", "s7", "s8", "Other"],
  );
  assert.equal(slices.at(-1)!.value, 1 + 2);
  assert.ok(Math.abs(slices.at(-1)!.end - Math.PI * 2) < 1e-9);
  assert.deepEqual(pieSlices(["a"], [0], "Other"), []);
});

test("values are written in the chosen format with their unit", () => {
  assert.equal(valueFormat("percent", undefined)(0.25), "25%");
  assert.equal(valueFormat(undefined, "ms")(1200), `${(1200).toLocaleString()} ms`);
  assert.equal(valueFormat(undefined, "%")(12), "12%");
  assert.match(valueFormat("compact", undefined)(12_300), /^12\.3\s?[kK]$/);
});

test("labels thin out so they do not overlap", () => {
  assert.equal(labelStride(10, 1000, 50), 1);
  assert.equal(labelStride(30, 300, 40), 4);
});

test("a smooth line passes through every point and stays flat where the data does", () => {
  assert.equal(smoothPath([]), "");
  assert.equal(smoothPath([[0, 5], [10, 7]]), "M0,5 L10,7");
  const d = smoothPath([[0, 10], [10, 0], [20, 0], [30, 10]]);
  assert.ok(d.startsWith("M0,10 C") && d.endsWith(" 30,10"));
  // Between the two equal points the curve does not bow above them.
  const middle = d.split(" C")[2].split(" ").map((p) => Number(p.split(",")[1]));
  assert.deepEqual(middle, [0, 0, 0]);
});
