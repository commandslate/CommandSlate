import "../../test/dom.ts";

import assert from "node:assert/strict";
import { test } from "node:test";

import { A2uiSurface, type ReactCatalogComponent } from "@a2ui/react";
import { MessageProcessor, STRICT_VALIDATION, type ProcessableMessage } from "@a2ui/web_core/v1_0";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";

import { deckCatalog } from "../_lib/catalog.ts";
import { createSurfaceOf } from "../_lib/envelope.ts";
import { pluginSurfaceId } from "../_lib/limits.ts";

type Components = Record<string, unknown>[];

/** [components] over [data] on the panel's strict processor, and the errors it reports. */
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

const OPTION = { xAxis: { type: "category" }, yAxis: {}, tooltip: { formatter: "{b}: {c}" }, series: [{ type: "bar", encode: { x: "day", y: "n" } }] };
const echart = (props: Record<string, unknown>) => [{ id: "root", component: "EChart", option: OPTION, data: { "@path": "/rows" }, ...props }];
const ROWS = { rows: [{ day: "Mon", n: 3 }] };

test("an EChart of any option passes the panel's strict processor, as the guard passes it", () => {
  for (const good of [echart({}), echart({ data: undefined, title: { "@path": "/t" }, height: 640, weight: 1 }), echart({ option: { series: [{ type: "sankey", links: [] }] } })]) {
    const made = build(good, ROWS);
    assert.deepEqual(made.errors, [], JSON.stringify(good));
    made.processor.dispose();
  }
});

test("a malformed EChart is refused by the panel's strict processor, as the guard refuses it", () => {
  for (const bad of [echart({ option: "bar" }), echart({ option: [1] }), echart({ data: "rows" }), echart({ height: 700 }), echart({ script: "x" }), [{ id: "root", component: "EChart" }]]) {
    const made = build(bad, ROWS);
    assert.ok(made.errors.length > 0, JSON.stringify(bad));
    made.processor.dispose();
  }
});

test("an EChart draws its title as the figure's caption", async () => {
  const made = build(echart({ title: "Latency" }), ROWS);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => root.render(createElement(A2uiSurface, { surface: made.surface! })));
  assert.equal(host.querySelector("figcaption")?.textContent, "Latency");
  await act(() => root.unmount());
  made.processor.dispose();
});
