import "../../test/dom.ts";

import assert from "node:assert/strict";
import { test } from "node:test";

import { A2uiSurface, type ReactCatalogComponent } from "@a2ui/react";
import { MessageProcessor, STRICT_VALIDATION, type ActionPayload, type ProcessableMessage } from "@a2ui/web_core/v1_0";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";

import { deckCatalog } from "../_lib/catalog.ts";
import { createSurfaceOf } from "../_lib/envelope.ts";
import { pluginSurfaceId } from "../_lib/limits.ts";

type Components = Record<string, unknown>[];

/** [components] over [data] on the panel's strict processor, the errors it reports and the actions it sends. */
function build(components: Components, data: Record<string, unknown> = {}) {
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

/** Draws [components] and hands the page to [run]; unmounted after. */
async function drawn(components: Components, data: Record<string, unknown>, run: (host: HTMLElement, made: ReturnType<typeof build>) => Promise<void>) {
  const made = build(components, data);
  assert.deepEqual(made.errors, []);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => root.render(createElement(A2uiSurface, { surface: made.surface! })));
  try {
    await run(host, made);
  } finally {
    await act(() => root.unmount());
    host.remove();
    made.processor.dispose();
  }
}

const text = (id: string, value: string) => ({ id, component: "Text", text: value });
const event = (name: string) => ({ event: { name } });
const click = (el: Element | null) => act(async () => void (el as HTMLElement).click());

const EVERY: Components = [
  { id: "root", component: "Column", children: ["acc", "menu", "pop", "tip", "steps", "split", "key"] },
  { id: "acc", component: "Accordion", multiple: true, items: [{ title: "One", child: "t1", open: true }, { title: { "@path": "/name" }, child: "t2" }] },
  { id: "menu", component: "Menu", label: "More", variant: "borderless", items: [{ label: "Delete", danger: true, action: event("delete") }] },
  { id: "pop", component: "Popover", label: "Filters", content: "t3" },
  { id: "tip", component: "Tooltip", text: "Why", child: "t4" },
  { id: "steps", component: "Stepper", value: { "@path": "/step" }, action: event("done"), steps: [{ title: "A", child: "t5" }, { title: "B", child: "t6" }] },
  { id: "split", component: "Splitter", first: "t7", second: "t8", direction: "vertical", value: { "@path": "/split" }, height: 300 },
  { id: "key", component: "Hotkey", keys: "mod+shift+u", label: "Go", action: event("go") },
  ...["t1", "t2", "t3", "t4", "t5", "t6", "t7", "t8"].map((id) => text(id, id)),
];
const DATA = { step: 0, split: 0.4, name: "Two" };

/** EVERY with component [id]'s [key] set to [value] (undefined removes it). */
const withProp = (id: string, key: string, value: unknown): Components =>
  EVERY.map((c) => {
    if (c.id !== id) return c;
    const next = { ...c, [key]: value };
    if (value === undefined) delete next[key];
    return next;
  });

test("every interactive container passes the panel's strict processor, as the guard passes it", () => {
  const made = build(EVERY, DATA);
  assert.deepEqual(made.errors, []);
  made.processor.dispose();
});

test("a malformed interactive container is refused, as the guard refuses it", () => {
  const bad: Components[] = [
    withProp("acc", "items", []),
    withProp("acc", "items", [{ title: "One", child: "t1", color: "red" }]),
    withProp("menu", "items", [{ label: "No action" }]),
    withProp("menu", "variant", "danger"),
    withProp("pop", "content", undefined),
    withProp("tip", "child", undefined),
    withProp("steps", "value", 0),
    withProp("split", "height", 2000),
    withProp("split", "direction", "diagonal"),
    withProp("key", "keys", "Mod+U"),
    withProp("key", "keys", "mod+escape"),
    withProp("key", "action", undefined),
  ];
  for (const components of bad) {
    const made = build(components, DATA);
    assert.ok(made.errors.length > 0, JSON.stringify(components.find((c) => c.id !== "root" && !String(c.id).startsWith("t"))));
    made.processor.dispose();
  }
});

test("every interactive container refuses a property it does not declare", () => {
  for (const id of ["acc", "menu", "pop", "tip", "steps", "split", "key"]) {
    for (const key of ["className", "style", "color"]) {
      const made = build(withProp(id, key, "x"), DATA);
      assert.ok(made.errors.length > 0, `${id}.${key}`);
      made.processor.dispose();
    }
  }
});

test("an Accordion opens and folds its sections, one at a time unless multiple", async () => {
  const items = [
    { title: "One", child: "t1", open: true },
    { title: "Two", child: "t2" },
  ];
  await drawn([{ id: "root", component: "Accordion", items }, text("t1", "first"), text("t2", "second")], {}, async (host) => {
    const [one, two] = host.querySelectorAll("button[aria-expanded]");
    assert.equal(one!.getAttribute("aria-expanded"), "true");
    assert.match(host.textContent ?? "", /first/);
    await click(two!);
    assert.equal(one!.getAttribute("aria-expanded"), "false");
    assert.equal(two!.getAttribute("aria-expanded"), "true");
    assert.doesNotMatch(host.textContent ?? "", /first/);
    assert.match(host.textContent ?? "", /second/);
  });
  await drawn([{ id: "root", component: "Accordion", multiple: true, items }, text("t1", "first"), text("t2", "second")], {}, async (host) => {
    await click(host.querySelectorAll("button[aria-expanded]")[1]!);
    assert.equal(host.querySelectorAll("button[aria-expanded=true]").length, 2);
  });
});

test("a Menu's row sends its action, and a Popover holds its content", async () => {
  await drawn(EVERY, DATA, async (host, made) => {
    await click(host.querySelector("button[aria-haspopup=menu]"));
    const row = [...document.querySelectorAll("[role=menuitem]")].find((el) => el.textContent === "Delete");
    assert.ok(row, "the menu's row is drawn");
    await click(row!);
    await act(async () => {});
    assert.deepEqual(
      made.actions.map((a) => a.name),
      ["delete"],
    );
    await click(host.querySelector("button[aria-haspopup=dialog]"));
    assert.equal(document.querySelector("[data-plugin-popover]")?.textContent, "t3");
  });
});

test("a Tooltip on plain content is a Tab stop described by a role=tooltip that focus shows and Escape hides", async () => {
  await drawn([{ id: "root", component: "Tooltip", text: "Why it is slow", child: "t1" }, text("t1", "p95")], {}, async (host) => {
    const trigger = host.querySelector<HTMLElement>("[tabindex='0']")!;
    assert.ok(trigger, "the wrapper takes focus");
    assert.equal(trigger.hasAttribute("title"), false);
    const described = () => document.getElementById(trigger.getAttribute("aria-describedby")!);
    assert.equal(described()?.getAttribute("role"), "tooltip");
    assert.equal(described()?.textContent, "Why it is slow");
    assert.equal(described()?.hidden, true);
    // jsdom lays nothing out; the bubble goes when what it names has no size.
    trigger.getBoundingClientRect = () => ({ left: 10, top: 10, right: 50, bottom: 30, width: 40, height: 20, x: 10, y: 10, toJSON: () => ({}) });
    await act(async () => trigger.focus());
    await act(() => new Promise((done) => setTimeout(done, 300)));
    assert.equal(described()?.hidden, false);
    assert.equal(described()?.parentElement, document.body, "drawn by ui/Tooltip over everything");
    await act(async () => void trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
    assert.equal(described()?.hidden, true);
  });
});

test("a Tooltip on a control describes the control and adds no Tab stop of its own", async () => {
  await drawn(
    [{ id: "root", component: "Tooltip", text: "Runs the checks again", child: "go" }, { id: "go", component: "Button", child: "t1", action: event("go") }, text("t1", "Recheck")],
    {},
    async (host) => {
      assert.equal(host.querySelector("[tabindex='0']"), null);
      const button = host.querySelector("button")!;
      assert.equal(document.getElementById(button.getAttribute("aria-describedby")!)?.textContent, "Runs the checks again");
    },
  );
});

test("a Stepper writes the step it moves to, and its Finish sends the action", async () => {
  await drawn(EVERY, DATA, async (host, made) => {
    const next = [...host.querySelectorAll("button")].find((b) => b.textContent === "Next");
    await click(next!);
    assert.equal(made.surface!.dataModel.get("/step"), 1);
    assert.match(host.querySelector("[aria-live]")?.textContent ?? "", /Step 2 of 2: B/);
    // The step passed is marked done; the one left is out of reach until it is shown.
    assert.ok(host.querySelector("button[aria-label='A, done'] svg"));
    const bodies = [...host.querySelectorAll("[data-step-hidden], [role=group]")];
    assert.deepEqual(
      bodies.map((b) => [b.textContent, b.hasAttribute("inert")]),
      [
        ["t5", true],
        ["t6", false],
      ],
    );
    const finish = [...host.querySelectorAll("button")].find((b) => b.textContent === "Finish");
    await click(finish!);
    await act(async () => {});
    assert.ok(made.actions.some((a) => a.name === "done"));
    await click([...host.querySelectorAll("button")].find((b) => b.textContent === "Back")!);
    assert.equal(made.surface!.dataModel.get("/step"), 0);
  });
});

test("a Splitter's seam is a separator a screen reader hears the share of", async () => {
  await drawn(EVERY, DATA, async (host) => {
    const seam = host.querySelector("[role=separator]");
    assert.equal(seam?.getAttribute("aria-valuenow"), "40");
    assert.equal(seam?.getAttribute("aria-orientation"), "horizontal");
  });
});

test("a Hotkey on one of the app's shortcuts, or one that types, shows the operator nothing, warns the author and never fires", async () => {
  const warned: string[] = [];
  const warn = console.warn;
  console.warn = (...args: unknown[]) => void warned.push(args.map(String).join(" "));
  try {
    const components = [
      { id: "root", component: "Column", children: ["taken", "types", "t1"] },
      { id: "taken", component: "Hotkey", keys: "mod+k", label: "Search", action: event("go") },
      { id: "types", component: "Hotkey", keys: "shift+r", label: "Refresh", action: event("go") },
      text("t1", "x"),
    ];
    await drawn(components, {}, async (host, made) => {
      assert.equal(host.querySelector("kbd, [aria-keyshortcuts]"), null);
      assert.doesNotMatch(host.textContent ?? "", /Search|Refresh|shortcut|type into/);
      assert.ok(warned.some((w) => w.includes("mod+k is off") && w.includes("own shortcuts")), warned.join("\n"));
      assert.ok(warned.some((w) => w.includes("shift+r is off") && w.includes("type into a field")), warned.join("\n"));
      const inside = host.querySelector("p, span") as HTMLElement;
      inside.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
      await act(async () => void window.dispatchEvent(new KeyboardEvent("keydown", { key: "k", code: "KeyK", ctrlKey: true, bubbles: true })));
      assert.equal(made.actions.length, 0);
    });
  } finally {
    console.warn = warn;
  }
});

test("a Hotkey fires while the panel holding it is in use, and not otherwise", async () => {
  const components = [{ id: "root", component: "Column", children: ["key", "go"] }, { id: "key", component: "Hotkey", keys: "mod+shift+u", label: "Go", action: event("go") }, { id: "go", component: "Button", child: "t1", action: event("press") }, text("t1", "Press")];
  await drawn(components, {}, async (host, made) => {
    const press = (target: EventTarget) =>
      act(async () => void target.dispatchEvent(new KeyboardEvent("keydown", { key: "U", code: "KeyU", ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true })));
    // Focus elsewhere on the page: nothing.
    const outside = document.createElement("button");
    document.body.append(outside);
    outside.focus();
    await press(outside);
    assert.equal(made.actions.length, 0);
    // Focus on the panel's own button: it fires, and the key is marked handled.
    const button = host.querySelector("button")!;
    button.focus();
    await press(button);
    await act(async () => {});
    assert.deepEqual(
      made.actions.map((a) => a.name),
      ["go"],
    );
    outside.remove();
  });
});
