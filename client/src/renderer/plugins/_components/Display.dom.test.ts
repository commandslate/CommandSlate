import "../../test/dom.ts";

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mock, test } from "node:test";

import { A2uiSurface, type ReactCatalogComponent } from "@a2ui/react";
import { MessageProcessor, STRICT_VALIDATION, type ActionPayload, type ProcessableMessage } from "@a2ui/web_core/v1_0";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";

import { deckCatalog } from "../_lib/catalog.ts";
import * as apis from "../_lib/displayApis.ts";
import { createSurfaceOf, updateDataModelOf } from "../_lib/envelope.ts";
import { pluginSurfaceId } from "../_lib/limits.ts";

type Components = Record<string, unknown>[];

/** [components] over [data] on the strict processor a panel uses, with its errors and the actions it sent. */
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

async function draw(components: Components, data: Record<string, unknown>) {
  const made = build(components, data);
  assert.deepEqual(made.errors, []);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => root.render(createElement(A2uiSurface, { surface: made.surface! })));
  return {
    host,
    actions: made.actions,
    update: (next: Record<string, unknown>) => act(async () => made.processor.processMessages([updateDataModelOf("t", next) as unknown as ProcessableMessage])),
    done: async () => {
      await act(async () => root.unmount());
      host.remove();
      made.processor.dispose();
    },
  };
}

const MANIFEST = JSON.parse(readFileSync(new URL("../../../../../protocol/a2ui-deck-catalog.json", import.meta.url), "utf8")) as {
  components: Record<string, { properties: Record<string, unknown>; required: string[] }>;
};
const DISPLAY = [apis.CodeBlockApi, apis.DiffBlockApi, apis.AvatarApi, apis.KeyValueApi, apis.TimelineApi, apis.EmptyStateApi, apis.SkeletonApi, apis.TimerApi];

test("the Display group's schemas match the deck manifest and are in the deck catalog", () => {
  for (const api of DISPLAY) {
    const spec = MANIFEST.components[api.name];
    assert.ok(spec, api.name);
    const shape = api.schema.shape as Record<string, { isOptional(): boolean }>;
    assert.deepEqual(Object.keys(shape).sort(), Object.keys(spec.properties).sort(), api.name);
    const required = Object.keys(shape).filter((k) => !shape[k]!.isOptional());
    assert.deepEqual(required.sort(), [...spec.required].sort(), api.name);
    assert.ok(deckCatalog.components.has(api.name), api.name);
  }
});

test("a Display component with an undeclared or malformed property is refused", () => {
  const refused: Components[] = [
    [{ id: "root", component: "CodeBlock", code: "x", style: "color: red" }],
    [{ id: "root", component: "CodeBlock" }],
    [{ id: "root", component: "DiffBlock", diff: "x", className: "big" }],
    [{ id: "root", component: "Avatar", name: "Ada", size: "huge" }],
    [{ id: "root", component: "Avatar", name: "Ada", url: "https://example.com/a.png" }],
    [{ id: "root", component: "KeyValue", items: [{ label: "a", value: "b", color: "red" }] }],
    [{ id: "root", component: "Timeline", items: [{ title: "a", tone: "purple" }] }],
    [{ id: "root", component: "EmptyState", title: "x", icon: "rocket" }],
    [{ id: "root", component: "Skeleton", lines: 13 }],
    [{ id: "root", component: "Skeleton", height: 4 }],
    [{ id: "root", component: "Timer" }],
    [{ id: "root", component: "Timer", target: "2026-12-09T10:00:00Z", color: "red" }],
  ];
  for (const bad of refused) {
    const made = build(bad, {});
    assert.ok(made.errors.length > 0, JSON.stringify(bad));
    made.processor.dispose();
  }
});

test("every Display component draws, with its parts named for a screen reader", async () => {
  const view = await draw(
    [
      { id: "root", component: "Column", children: ["code", "diff", "who", "facts", "history", "none", "wait"] },
      { id: "code", component: "CodeBlock", code: { "@path": "/code" }, language: "ts", title: "limits.ts" },
      { id: "diff", component: "DiffBlock", diff: "@@ -1 +1 @@\n-a\n+b" },
      { id: "who", component: "Avatar", name: "Ada Lovelace" },
      { id: "facts", component: "KeyValue", items: { "@path": "/facts" } },
      { id: "history", component: "Timeline", items: [{ title: "Tagged", tone: "info" }, { title: "Shipped", tone: "success" }] },
      { id: "none", component: "EmptyState", title: "No runs yet", actionLabel: "Start", action: { event: { name: "start" } } },
      { id: "wait", component: "Skeleton", lines: 4 },
    ],
    { code: "const a = 1;", facts: [{ label: "Branch", value: "main" }] },
  );
  const { host } = view;
  assert.equal(host.querySelector('figure[aria-label="limits.ts"]')?.textContent?.includes("const a = 1;"), true);
  assert.ok(host.querySelector('figure[aria-label="Changes"]'));
  assert.equal(host.querySelector('[role="img"][aria-label="Ada Lovelace"]')?.textContent, "AL");
  assert.deepEqual(Array.from(host.querySelectorAll("dt")).map((d) => d.textContent), ["Branch"]);
  assert.deepEqual(Array.from(host.querySelectorAll("ol li")).map((li) => li.getAttribute("data-tone")), ["info", "success"]);
  assert.equal(host.querySelector('[role="status"][aria-label="Loading"]')?.children.length, 4);

  await view.update({ code: "const a = 1;", facts: [{ label: "Branch", value: "main" }, { label: "Open", value: 3 }, { label: "Canary", value: true }, { label: "Frozen", value: false }] });
  assert.deepEqual(Array.from(host.querySelectorAll("dd")).map((d) => d.textContent), ["main", "3", "Yes", "No"]);

  const start = Array.from(host.querySelectorAll("button")).find((b) => b.textContent === "Start")!;
  await act(async () => start.click());
  assert.deepEqual(view.actions.map((a) => a.name), ["start"]);
  await view.done();
});

test("a Timer counts down to its bound target and sends its action once", async () => {
  mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.UTC(2026, 11, 9, 9, 59, 58) });
  try {
    const view = await draw(
      [{ id: "root", component: "Timer", target: { "@path": "/due" }, label: "Standup", action: { event: { name: "standup" } } }],
      { due: "2026-12-09T10:00:00Z" },
    );
    const clock = () => view.host.querySelector('[role="timer"]')!.textContent;
    assert.match(clock()!, /0:02/);
    await act(async () => mock.timers.tick(1_000));
    assert.match(clock()!, /0:01/);
    await act(async () => mock.timers.tick(1_000));
    assert.match(clock()!, /0:00Done/);
    await act(async () => mock.timers.tick(10_000));
    assert.deepEqual(view.actions.map((a) => a.name), ["standup"]);

    // A new target starts it again, and fires once more.
    await view.update({ due: "2026-12-09T10:00:15Z" });
    await act(async () => mock.timers.tick(5_000));
    assert.deepEqual(view.actions.map((a) => a.name), ["standup", "standup"]);
    await view.done();

    // Opened after its target has passed, it shows 0:00 and sends nothing.
    const late = await draw([{ id: "root", component: "Timer", target: "2026-12-09T09:00:00Z", action: { event: { name: "late" } } }], {});
    await act(async () => mock.timers.tick(5_000));
    assert.match(late.host.textContent!, /0:00/);
    assert.deepEqual(late.actions, []);
    await late.done();
  } finally {
    mock.timers.reset();
  }
});

test("the agents' guide's Display examples draw on the panel's strict processor", async () => {
  const guide = readFileSync(new URL("../../../../../prompts/tools/plugin_spec_guide.md", import.meta.url), "utf8");
  const examples = guide
    .split("\n")
    .filter((l) => l.startsWith("Display example"))
    .map((l) => JSON.parse(l.slice(l.indexOf("{"))) as { components: Components; dataModel: Record<string, unknown> });
  assert.ok(examples.length > 0);
  for (const example of examples) {
    const view = await draw(example.components, example.dataModel);
    await view.done();
  }
});
