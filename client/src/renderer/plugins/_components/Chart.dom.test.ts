import "../../test/dom.ts";

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { A2uiSurface, type ReactCatalogComponent } from "@a2ui/react";
import { MessageProcessor, STRICT_VALIDATION, type ProcessableMessage } from "@a2ui/web_core/v1_0";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";

import { l10n } from "../../l10n.ts";
import { deckCatalog } from "../_lib/catalog.ts";
import { createSurfaceOf, updateDataModelOf } from "../_lib/envelope.ts";
import { pluginSurfaceId } from "../_lib/limits.ts";

type Components = Record<string, unknown>[];

/** [components] over [data] as a panel builds them: the strict processor on the deck catalog, and its first error. */
function build(components: Components, data: Record<string, unknown>) {
  const errors: string[] = [];
  const processor = new MessageProcessor<ReactCatalogComponent>([deckCatalog], () => {}, {
    version: "v1.0",
    validationConfig: STRICT_VALIDATION,
    reportErrorsOnly: true,
    errorHandler: (e) => void errors.push(e.error.path ? `${e.error.path}: ${e.error.message}` : e.error.message),
  });
  processor.processMessages([createSurfaceOf("t", components, data) as unknown as ProcessableMessage]);
  return { processor, surface: processor.getSurface(pluginSurfaceId("t")), errors };
}

async function draw(components: Components, data: Record<string, unknown>) {
  const made = build(components, data);
  assert.deepEqual(made.errors, []);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => root.render(createElement(A2uiSurface, { surface: made.surface! })));
  return {
    host,
    update: (next: Record<string, unknown>) =>
      act(async () => made.processor.processMessages([updateDataModelOf("t", next) as unknown as ProcessableMessage])),
    done: () => act(() => root.unmount()),
  };
}

const chart = (props: Record<string, unknown>) => [
  { id: "root", component: "Chart", data: { "@path": "/rows" }, x: "day", series: [{ key: "ok", label: "Succeeded" }, { key: "failed", label: "Failed" }], ...props },
];
const ROWS = { rows: [{ day: "Mon", ok: 5, failed: 0 }, { day: "Tue", ok: 4, failed: 1 }, { day: "Wed", ok: 6, failed: 2 }] };

test("every chart type draws its marks from bound rows, with a legend for two series", async () => {
  for (const type of ["bar", "line", "area", "pie", "donut"]) {
    const view = await draw(chart({ type, stacked: type === "bar" }), ROWS);
    const figure = view.host.querySelector(`[data-chart="${type}"]`);
    assert.ok(figure, type);
    assert.ok(figure.querySelectorAll("svg path").length > 0, `${type} drew no marks`);
    assert.equal(figure.querySelector("svg")!.getAttribute("role"), "img");
    // A pie's legend names its slices, each with its value; a bar's or line's its two series.
    const legend = Array.from(figure.querySelectorAll(".legendItem")).map((li) => [li.textContent!.replace(li.querySelector(".legendValue")?.textContent ?? "", ""), li.querySelector(".legendValue")?.textContent ?? null]);
    const slices = [["Mon", "5"], ["Tue", "4"], ["Wed", "6"]];
    assert.deepEqual(legend, type === "pie" || type === "donut" ? slices : [["Succeeded", null], ["Failed", null]], type);
    await view.done();
  }
});

test("bars are never thicker than 32px, however wide their band", async () => {
  const view = await draw(chart({ type: "bar" }), ROWS);
  for (const path of view.host.querySelectorAll<SVGPathElement>("svg path")) {
    const xs = Array.from(path.getAttribute("d")!.matchAll(/[ML]([\d.]+),/g), (m) => Number(m[1]));
    assert.ok(Math.max(...xs) - Math.min(...xs) <= 32.001, path.getAttribute("d")!);
  }
  await view.done();
});

test("a line's ends are labelled with its series' names, and one series' with its value", async () => {
  const two = await draw(chart({ type: "line" }), ROWS);
  assert.deepEqual(Array.from(two.host.querySelectorAll(".endLabel"), (t) => t.textContent), ["Succeeded", "Failed"]);
  // The legend stays beside them, its keys short lines.
  assert.equal(two.host.querySelectorAll(".legendItem .lineKey").length, 2);
  await two.done();
  const one = await draw(chart({ type: "line", unit: "ms", series: [{ key: "ok", label: "Succeeded" }] }), ROWS);
  assert.deepEqual(Array.from(one.host.querySelectorAll(".endLabel"), (t) => t.textContent), ["6 ms"]);
  assert.equal(one.host.querySelector(".legend"), null);
  await one.done();
  // Bars carry none: the axis and the tooltip do.
  const bars = await draw(chart({ type: "bar" }), ROWS);
  assert.equal(bars.host.querySelectorAll(".endLabel").length, 0);
  await bars.done();
});

test("the arrow keys step through the rows, showing and saying each one's values", async () => {
  const view = await draw(chart({ type: "bar" }), ROWS);
  const svg = view.host.querySelector<SVGSVGElement>("svg")!;
  assert.equal(svg.getAttribute("tabindex"), "0");
  const key = (k: string) => act(async () => void svg.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true })));
  await key("ArrowRight");
  assert.equal(view.host.querySelector(".tipHead")?.textContent, "Mon");
  await key("ArrowRight");
  assert.equal(view.host.querySelector(".tipHead")?.textContent, "Tue");
  assert.equal(view.host.querySelector(".readout")?.textContent, "Tue, Succeeded 4, Failed 1");
  await key("End");
  assert.equal(view.host.querySelector(".tipHead")?.textContent, "Wed");
  await key("Escape");
  assert.equal(view.host.querySelector(".tipHead"), null);
  await view.done();
});

test("an axis that reaches 10,000 writes every tick compact", async () => {
  const view = await draw(chart({ type: "bar", series: [{ key: "n" }] }), { rows: [{ day: "Mon", n: 12000 }, { day: "Tue", n: 3000 }] });
  const ticks = Array.from(view.host.querySelectorAll("text.tick"), (t) => t.textContent).filter((t) => !/^[A-Z]/.test(t!));
  assert.ok(ticks.includes("0") && ticks.some((t) => /k$/i.test(t!)), ticks.join(" "));
  assert.ok(!ticks.some((t) => t!.includes(",")), ticks.join(" "));
  await view.done();
});

test("rows that are not a list say so rather than drawing nothing", async () => {
  const view = await draw(chart({ type: "line" }), { rows: "soon" });
  assert.equal(view.host.querySelector(".empty")?.textContent, l10n.plugins.user.chartNoData);
  assert.equal(view.host.querySelector("svg"), null);
  // The agent's later write of real rows draws it in place.
  await view.update(ROWS);
  assert.ok(view.host.querySelectorAll("svg path").length > 0);
  await view.done();
});

test("the table view gives every value in the chart's format", async () => {
  const view = await draw(chart({ type: "bar", unit: "ms" }), ROWS);
  const toggle = view.host.querySelector<HTMLButtonElement>(".toggle")!;
  assert.equal(toggle.textContent, l10n.plugins.user.chartShowTable);
  await act(async () => toggle.click());
  const cells = Array.from(view.host.querySelectorAll("tbody tr")).map((tr) => Array.from(tr.children).map((c) => c.textContent));
  assert.deepEqual(cells, [
    ["Mon", "5 ms", "0 ms"],
    ["Tue", "4 ms", "1 ms"],
    ["Wed", "6 ms", "2 ms"],
  ]);
  await view.done();
});

test("a malformed chart is refused by the panel's strict processor, as the guard refuses it", () => {
  for (const bad of [
    chart({ type: "scatter" }),
    chart({ type: "bar", colors: ["red"] }),
    chart({ type: "bar", data: "rows" }),
    chart({ type: "bar", series: [] }),
    chart({ type: "bar", series: Array.from({ length: 9 }, (_, i) => ({ key: `k${i}` })) }),
    chart({ type: "bar", height: 2000 }),
    [{ id: "root", component: "Chart", type: "bar", data: [], series: [{ key: "n" }] }],
  ]) {
    const made = build(bad, ROWS);
    assert.ok(made.errors.length > 0, JSON.stringify(bad));
    made.processor.dispose();
  }
});

test("every example in the agents' plugin guide draws on the panel's strict processor", async () => {
  const guide = readFileSync(new URL("../../../../../prompts/tools/plugin_spec_guide.md", import.meta.url), "utf8");
  const examples = guide
    .split("\n")
    .filter((l) => l.startsWith("Example"))
    .map((l) => JSON.parse(l.slice(l.indexOf("{"))) as { components: Components; dataModel: Record<string, unknown> });
  assert.equal(examples.length, 3);
  for (const example of examples) {
    const view = await draw(example.components, example.dataModel);
    view.done();
  }
  const report = examples[2];
  const view = await draw(report.components, report.dataModel);
  assert.deepEqual(
    Array.from(view.host.querySelectorAll("figure")).map((f) => f.getAttribute("data-chart")),
    ["bar", "donut"],
  );
  await view.done();
});
