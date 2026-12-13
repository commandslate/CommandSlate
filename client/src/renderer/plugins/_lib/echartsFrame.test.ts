import assert from "node:assert/strict";
import { test } from "node:test";

import { chartDocument, chartTheme, inDeckLook, withData, withDeckMarks } from "./echartsFrame.ts";

test("rows become the dataset's source, and the option given is never changed", () => {
  const option = { series: [{ type: "bar" }] };
  const rows = [{ day: "Mon", n: 3 }];
  const out = withData(option, rows);
  assert.deepEqual(out, { series: [{ type: "bar" }], dataset: { source: rows } });
  assert.deepEqual(option, { series: [{ type: "bar" }] });
  assert.notEqual(out.dataset && (out.dataset as { source: unknown }).source, rows);
});

test("rows fill the first of several datasets and keep the rest of the one there", () => {
  const rows = [{ x: 1 }];
  assert.deepEqual(withData({ dataset: { dimensions: ["x"], source: [] } }, rows), { dataset: { dimensions: ["x"], source: rows } });
  assert.deepEqual(withData({ dataset: [{ source: [] }, { transform: { type: "sort" } }] }, rows), { dataset: [{ source: rows }, { transform: { type: "sort" } }] });
});

test("no rows leave the option as it is, and an option that is not one is an empty option", () => {
  assert.deepEqual(withData({ dataset: { source: [[1]] } }, undefined), { dataset: { source: [[1]] } });
  assert.deepEqual(withData({ a: 1 }, "rows"), { a: 1 });
  for (const option of [null, undefined, "bar", 5, [1, 2]]) assert.deepEqual(withData(option, undefined), {}, String(option));
});

const INKS = { series: ["red", "blue", "green", "gold"], text: "white", muted: "grey", faint: "silver", line: "black", surface: "navy", wash: "slate", ramp: ["pale", "red", "deep"], ground: "ivory", font: "Inter" };

test("the theme takes the series hues in order and inks every axis in the faint text colour", () => {
  const theme = chartTheme(INKS);
  assert.deepEqual(theme.color, INKS.series);
  assert.equal(theme.backgroundColor, "transparent");
  for (const axis of ["categoryAxis", "valueAxis", "logAxis", "timeAxis"]) {
    const a = theme[axis] as { axisLabel: { color: string }; axisTick: { show: boolean } };
    assert.equal(a.axisLabel.color, "silver", axis);
    assert.equal(a.axisTick.show, false, axis);
  }
  // Gridlines are solid hairlines, never dashed.
  assert.deepEqual((theme.valueAxis as { splitLine: { lineStyle: unknown } }).splitLine.lineStyle, { color: "black", width: 1, type: "solid" });
  const tooltip = theme.tooltip as Record<string, unknown>;
  assert.equal(tooltip.backgroundColor, "navy");
  assert.equal(tooltip.borderColor, "black");
  // A heatmap ramps in one hue.
  assert.deepEqual((theme.visualMap as { inRange: { color: string[] } }).inRange.color, ["pale", "red", "deep"]);
  // Bars are at most 24px; dots are ringed in the ground.
  assert.equal((theme.bar as { barMaxWidth: number }).barMaxWidth, 24);
  assert.deepEqual((theme.scatter as { itemStyle: unknown }).itemStyle, { borderColor: "ivory", borderWidth: 2 });
  // Its cells are gapped in what the chart sits on, since a see-through border shows no gap.
  assert.equal((theme.heatmap as { itemStyle: { borderColor: string } }).itemStyle.borderColor, "ivory");
});

test("an option's own palette, background and type give way to the deck's, and a series' own colour stays", () => {
  const option = { color: ["#f00"], backgroundColor: "#fff", darkMode: false, textStyle: { fontFamily: "Comic Sans" }, series: [{ type: "bar", itemStyle: { color: "#c00" } }] };
  assert.deepEqual(inDeckLook(option), { series: [{ type: "bar", itemStyle: { color: "#c00" } }] });
  assert.equal(option.backgroundColor, "#fff");
});

type Series = { itemStyle?: Record<string, unknown>; areaStyle?: Record<string, unknown>; legendIcon?: string };
const seriesOf = (o: Record<string, unknown>) => o.series as Series[];

test("a bar's data end is rounded in its own orientation, and only a stack's outer segment, the rest parted by a gap", () => {
  const upright = withDeckMarks({ series: [{ type: "bar" }] }, "ivory");
  assert.deepEqual(seriesOf(upright)[0].itemStyle, { borderRadius: [4, 4, 0, 0] });
  const sideways = withDeckMarks({ xAxis: { type: "value" }, yAxis: { type: "category" }, series: [{ type: "bar" }] }, "ivory");
  assert.deepEqual(seriesOf(sideways)[0].itemStyle, { borderRadius: [0, 4, 4, 0] });
  const stacked = seriesOf(withDeckMarks({ series: [{ type: "bar", stack: "a" }, { type: "bar", stack: "a" }, { type: "bar" }] }, "ivory"));
  assert.deepEqual(stacked[0].itemStyle, { borderRadius: 0, borderColor: "ivory", borderWidth: 1 });
  assert.deepEqual(stacked[1].itemStyle, { borderRadius: [4, 4, 0, 0], borderColor: "ivory", borderWidth: 1 });
  assert.deepEqual(stacked[2].itemStyle, { borderRadius: [4, 4, 0, 0] });
  // An option's own corners stay.
  assert.deepEqual(seriesOf(withDeckMarks({ series: [{ type: "bar", itemStyle: { borderRadius: 9 } }] }, "ivory"))[0].itemStyle, { borderRadius: 9 });
});

test("an area is a soft wash, legend keys mirror the mark, and the option given is never changed", () => {
  const option = { series: [{ type: "line", areaStyle: {} }, { type: "line", areaStyle: { opacity: 0.4 } }, { type: "scatter" }] };
  const out = seriesOf(withDeckMarks(option, "ivory"));
  assert.deepEqual(out[0].areaStyle, { opacity: 0.1 });
  assert.deepEqual(out[1].areaStyle, { opacity: 0.4 });
  assert.equal(out[0].legendIcon, undefined);
  assert.equal(out[2].legendIcon, "roundRect");
  assert.deepEqual(option.series[0], { type: "line", areaStyle: {} });
});

test("a tooltip and a legend come when they are missing, a lone series' legend goes, and the option's own choices stay", () => {
  const lines = withDeckMarks({ series: [{ type: "line" }, { type: "line" }] }, "ivory");
  assert.deepEqual(lines.tooltip, { trigger: "axis", axisPointer: { type: "line" } });
  assert.deepEqual(lines.legend, {});
  assert.deepEqual(withDeckMarks({ series: [{ type: "bar" }] }, "ivory").tooltip, { trigger: "axis", axisPointer: { type: "shadow" } });
  assert.deepEqual(withDeckMarks({ series: [{ type: "heatmap" }] }, "ivory").tooltip, { trigger: "item" });
  assert.deepEqual(withDeckMarks({ legend: {}, series: [{ type: "bar" }] }, "ivory").legend, { show: false });
  assert.deepEqual(withDeckMarks({ legend: { show: true }, series: [{ type: "bar" }] }, "ivory").legend, { show: true });
  assert.deepEqual(withDeckMarks({ legend: {}, series: [{ type: "pie" }] }, "ivory").legend, {});
  assert.equal(withDeckMarks({ tooltip: { show: false }, series: [{ type: "line" }] }, "ivory").tooltip && true, true);
  assert.deepEqual(withDeckMarks({ title: { text: "x" } }, "ivory"), { title: { text: "x" } });
});

test("the chart page holds the library inline, unable to close its own script early", () => {
  const html = chartDocument('var echarts = {}; var s = "</script><img src=x>";');
  assert.equal(html.match(/<\/script>/g)?.length, 2);
  assert.ok(html.includes("<\\/script><img src=x>"));
  assert.ok(html.includes('<div id="chart"></div>'));
});
