import "../../test/dom.ts";

import assert from "node:assert/strict";
import { test } from "node:test";

import { A2uiSurface, type ReactCatalogComponent } from "@a2ui/react";
import { MessageProcessor, STRICT_VALIDATION, type ActionPayload, type ProcessableMessage } from "@a2ui/web_core/v1_0";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";

import { CANVAS_MESSAGE } from "../_lib/canvas.ts";
import { deckCatalog } from "../_lib/catalog.ts";
import { createSurfaceOf } from "../_lib/envelope.ts";
import { MAX_CANVAS_HTML_LENGTH, mediaBindingsOk, pluginSurfaceId } from "../_lib/limits.ts";

type Components = Record<string, unknown>[];

// Every canvas document is "staged" at about:blank, so the frame has a window and fetches nothing.
const staged: string[] = [];
const bridge = window.commandslate;
Object.assign(window, {
  commandslate: new Proxy(bridge, {
    get: (target, name) =>
      name === "stageCanvasDocument" ? async (html: string) => (staged.push(html), "about:blank") : Reflect.get(target, name),
  }),
});

/** [components] over [data] on the panel's strict processor, its errors and the actions it raised. */
function build(components: Components, data: Record<string, unknown>) {
  const errors: string[] = [];
  const actions: ActionPayload[] = [];
  const processor = new MessageProcessor<ReactCatalogComponent>([deckCatalog], (a) => void actions.push(a), {
    version: "v1.0",
    validationConfig: STRICT_VALIDATION,
    reportErrorsOnly: true,
    errorHandler: (e) => void errors.push(e.error.path ? `${e.error.path}: ${e.error.message}` : e.error.message),
  });
  processor.processMessages([createSurfaceOf("t", components, data) as unknown as ProcessableMessage]);
  return { processor, surface: processor.getSurface(pluginSurfaceId("t")), errors, actions };
}

const canvas = (props: Record<string, unknown>) => [{ id: "root", component: "Canvas", html: "<p>hi</p>", ...props }];

test("a Canvas passes the panel's strict processor, as the guard passes it", () => {
  const full = canvas({ title: { "@path": "/t" }, height: 400, weight: 1, value: { "@path": "/out" }, send: { "@path": "/in" }, actions: ["pick", "game.over"] });
  for (const good of [canvas({}), full, canvas({ html: "x".repeat(MAX_CANVAS_HTML_LENGTH) })]) {
    const made = build(good, {});
    assert.deepEqual(made.errors, [], JSON.stringify(good).slice(0, 200));
    made.processor.dispose();
  }
});

test("a malformed Canvas, or one with a property it does not declare, is refused", () => {
  for (const bad of [
    [{ id: "root", component: "Canvas" }],
    canvas({ html: "" }),
    canvas({ html: { "@path": "/html" } }),
    canvas({ html: "x".repeat(MAX_CANVAS_HTML_LENGTH + 1) }),
    canvas({ height: 20 }),
    canvas({ height: 2000 }),
    canvas({ value: "out" }),
    canvas({ send: { x: 1 } }),
    canvas({ actions: ["1bad"] }),
    canvas({ actions: "pick" }),
    canvas({ actions: Array.from({ length: 33 }, (_, i) => `a${i}`) }),
    canvas({ src: "https://example.com" }),
    canvas({ sandbox: "allow-same-origin" }),
    canvas({ style: "color: red" }),
  ]) {
    const made = build(bad, {});
    assert.ok(made.errors.length > 0, JSON.stringify(bad).slice(0, 200));
    made.processor.dispose();
  }
});

test("a Canvas's value is an input's for the media rule: an Image may not read it", () => {
  const components = [
    { id: "root", component: "Column", children: ["c", "img"] },
    { id: "c", component: "Canvas", html: "<p></p>", value: { "@path": "/picked" } },
    { id: "img", component: "Image", url: { "@path": "/picked/url" } },
  ];
  assert.equal(mediaBindingsOk(components), false);
  assert.equal(mediaBindingsOk([components[0], { ...components[1], value: { "@path": "/other" } }, components[2]]), true);
});

/** Draws [components], waits for the frame, and gives what it needs to post as the frame. */
async function drawn(components: Components, data: Record<string, unknown>) {
  const made = build(components, data);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => root.render(createElement(A2uiSurface, { surface: made.surface! })));
  await act(async () => {});
  const frame = host.querySelector<HTMLIFrameElement>("iframe[data-canvas]");
  assert.ok(frame?.contentWindow, "the frame is drawn");
  const heard: unknown[] = [];
  frame.contentWindow.postMessage = ((m: unknown) => void heard.push(m)) as typeof frame.contentWindow.postMessage;
  const fromFrame = async (data: unknown, source: unknown = frame.contentWindow) => {
    await act(async () => void window.dispatchEvent(new MessageEvent("message", { data, source: source as Window })));
  };
  const done = async () => {
    await act(() => root.unmount());
    made.processor.dispose();
    host.remove();
  };
  return { made, frame, heard, fromFrame, done };
}

test("the frame is sandboxed with scripts only, named for a screen reader, and holds the plugin's HTML", async () => {
  const d = await drawn(canvas({ html: "<b>board</b>", title: "Board" }), {});
  assert.equal(d.frame.getAttribute("sandbox"), "allow-scripts");
  assert.equal(d.frame.title, "Board");
  assert.ok(staged.some((doc) => doc.includes("<b>board</b>")));
  await d.done();
});

test("the frame's set writes the bound value; one from another window, or malformed, does not", async () => {
  const d = await drawn(canvas({ value: { "@path": "/out" } }), { out: "untouched" });
  await d.fromFrame({ type: CANVAS_MESSAGE, kind: "set", value: { x: 1 } }, window);
  await d.fromFrame({ type: CANVAS_MESSAGE, kind: "set", value: { x: 2 }, path: "/elsewhere" });
  await d.fromFrame({ type: CANVAS_MESSAGE, kind: "set", value: "x".repeat(20_000) });
  assert.equal(d.made.surface!.dataModel.get("/out"), "untouched");
  await d.fromFrame({ type: CANVAS_MESSAGE, kind: "set", value: { x: 3 } });
  assert.deepEqual(d.made.surface!.dataModel.get("/out"), { x: 3 });
  await d.done();
});

test("once ready, the frame is sent the theme and what the send binding holds, and again when it changes", async () => {
  const d = await drawn(canvas({ send: { "@path": "/in" } }), { in: { level: 1 } });
  await d.fromFrame({ type: CANVAS_MESSAGE, kind: "ready" });
  const theme = d.heard.find((m) => (m as { kind?: string }).kind === "theme") as { vars: Record<string, string> } | undefined;
  assert.ok(theme && "--cs-text-primary" in theme.vars && "--cs-chart-1" in theme.vars);
  assert.deepEqual(d.heard.filter((m) => (m as { kind?: string }).kind === "message"), [{ type: CANVAS_MESSAGE, kind: "message", data: { level: 1 } }]);
  await act(async () => void d.made.surface!.dataModel.set("/in", { level: 2 }));
  assert.deepEqual(d.heard.at(-1), { type: CANVAS_MESSAGE, kind: "message", data: { level: 2 } });
  await d.done();
});

test("a write inside the sent object, as an input bound under it makes, sends the frame the whole object again", async () => {
  const d = await drawn(canvas({ send: { "@path": "/chart" } }), { chart: { range: "12h", limit: 1200 } });
  await d.fromFrame({ type: CANVAS_MESSAGE, kind: "ready" });
  await act(async () => void d.made.surface!.dataModel.set("/chart/range", "6h"));
  assert.deepEqual(d.heard.at(-1), { type: CANVAS_MESSAGE, kind: "message", data: { range: "6h", limit: 1200 } });
  await d.done();
});

test("a declared action from the operator's press is raised; an undeclared one never is", async () => {
  const d = await drawn(canvas({ actions: ["pick"] }), {});
  const activation = Object.getOwnPropertyDescriptor(navigator, "userActivation");
  Object.defineProperty(navigator, "userActivation", { configurable: true, value: { isActive: true } });
  try {
    await d.fromFrame({ type: CANVAS_MESSAGE, kind: "action", name: "drop", context: {} });
    await d.fromFrame({ type: CANVAS_MESSAGE, kind: "action", name: "pick", context: { cell: 4 } });
    await act(async () => {});
    assert.equal(d.made.actions.length, 1);
    assert.equal(d.made.actions[0].name, "pick");
    assert.deepEqual(d.made.actions[0].context, { cell: 4 });
  } finally {
    if (activation) Object.defineProperty(navigator, "userActivation", activation);
    else delete (navigator as { userActivation?: unknown }).userActivation;
  }
  await d.done();
});
