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

/** [components] over [data] as a panel builds them: the strict processor on the deck catalog, and its errors. */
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
    data: (path: string) => made.surface!.dataModel.get(path) as unknown,
    done: () =>
      act(() => {
        root.unmount();
        host.remove();
        made.processor.dispose();
      }),
  };
}

const at = (path: string) => ({ "@path": path });
const one = (component: Record<string, unknown>): Components => [{ id: "root", ...component }];

/** What a person does to a field: its value set as the browser sets it, then `input` and `change`. */
async function typeInto(el: Element, value: string) {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  await act(async () => {
    Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
  });
}
const click = (el: Element) => act(async () => void (el as HTMLElement).click());
const key = (el: Element, k: string) => act(async () => void el.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true })));

/** Every component of the group, bound, with what each needs. */
const ALL: Components = [
  { id: "root", component: "Column", children: ["when", "span", "on", "region", "mode", "size", "count", "labels", "price", "query", "notes"] },
  { id: "when", component: "DateTimeInput", label: "Due", value: at("/when"), enableDate: true, enableTime: true, min: "2026-01-01T00:00:00Z", max: "2026-12-31T23:59:00Z" },
  { id: "span", component: "DateRange", label: "Window", value: at("/span"), min: "2026-01-01", max: "2026-12-31", startLabel: "From", endLabel: "To" },
  { id: "on", component: "Switch", label: "Notify me", value: at("/on") },
  { id: "region", component: "Select", label: "Region", value: at("/region"), options: at("/regions"), searchable: true, placeholder: "Pick one" },
  { id: "mode", component: "SegmentedControl", label: "View", value: at("/mode"), options: [{ label: "List", value: "list" }, { label: "Board", value: "board" }] },
  { id: "size", component: "RadioGroup", label: "Size", value: at("/size"), options: [{ value: "s" }, { value: "m" }, { value: "l" }], direction: "horizontal" },
  { id: "count", component: "NumberStepper", label: "Replicas", value: at("/count"), min: 1, max: 5, step: 1 },
  { id: "labels", component: "TagInput", label: "Labels", value: at("/labels"), suggestions: ["security", "docs"], allowCustom: true, maxTags: 5 },
  { id: "price", component: "RangeSlider", label: "Price", value: at("/price"), min: 0, max: 100, step: 5 },
  { id: "query", component: "CodeEditor", label: "Query", value: at("/query"), language: "sql", rows: 4 },
  { id: "notes", component: "MarkdownEditor", label: "Notes", value: at("/notes"), rows: 3 },
];
const ALL_DATA = {
  when: "2026-12-09T14:30:00",
  span: { start: "2026-03-01", end: "2026-03-10" },
  on: false,
  region: "",
  regions: [{ label: "Frankfurt", value: "eu-central-1" }, { label: "Virginia", value: "us-east-1" }, "ap-south-1"],
  mode: "list",
  size: "m",
  count: 2,
  labels: ["docs"],
  price: [20, 60],
  query: "select 1;",
  notes: "**Ship** it",
};

test("every Inputs group component draws on the strict deck processor, labelled", async () => {
  const view = await draw(ALL, ALL_DATA);
  const q = (s: string) => view.host.querySelector(s);
  assert.equal((q('input[type="datetime-local"]') as HTMLInputElement).value, "2026-12-09T14:30");
  assert.equal(q('input[type="datetime-local"]')!.getAttribute("min"), "2026-01-01T00:00");
  assert.deepEqual(
    Array.from(view.host.querySelectorAll('input[type="date"]'), (i) => [(i as HTMLInputElement).value, i.getAttribute("aria-label")]),
    [
      ["2026-03-01", "Window: From"],
      ["2026-03-10", "Window: To"],
    ],
  );
  assert.equal(q('[role="switch"]')!.getAttribute("aria-label"), "Notify me");
  assert.equal(q('[aria-haspopup="listbox"]')!.getAttribute("aria-label"), "Region: Pick one");
  assert.equal(view.host.querySelectorAll('[role="radiogroup"]').length, 2);
  assert.equal(q('[role="spinbutton"]')!.getAttribute("aria-valuenow"), "2");
  assert.equal(q('[role="combobox"]') !== null, true);
  assert.deepEqual(
    Array.from(view.host.querySelectorAll('input[type="range"]'), (i) => [(i as HTMLInputElement).value, i.getAttribute("aria-label")]),
    [
      ["20", "Price, low"],
      ["60", "Price, high"],
    ],
  );
  assert.equal((q("textarea[spellcheck]") as HTMLTextAreaElement).value, "select 1;");
  assert.equal(q('textarea[aria-label="Notes"]') !== null, true);
  await view.done();
});

test("an unknown property, a bad enum or a value out of range is refused for each of the group", () => {
  const refused: Components[] = [
    one({ component: "DateTimeInput", value: at("/d"), style: "red" }),
    one({ component: "DateTimeInput", value: at("/d"), enableDate: "yes" }),
    one({ component: "DateRange", value: at("/r"), color: "red" }),
    one({ component: "DateRange" }),
    one({ component: "Switch", value: at("/s") }),
    one({ component: "Switch", value: at("/s"), label: "On", className: "x" }),
    one({ component: "Select", value: at("/v"), options: [] }),
    one({ component: "Select", value: at("/v"), options: [{ label: "A" }] }),
    one({ component: "Select", value: at("/v"), options: [{ value: "a", icon: "x" }] }),
    one({ component: "Select", value: at("/v"), options: [{ value: "a" }], filterable: true }),
    one({ component: "SegmentedControl", value: at("/v"), options: [{ value: "a" }], variant: "pill" }),
    one({ component: "RadioGroup", value: at("/v"), options: [{ value: "a" }], direction: "diagonal" }),
    one({ component: "NumberStepper", value: at("/n"), step: 0 }),
    one({ component: "NumberStepper", value: at("/n"), min: "1" }),
    one({ component: "TagInput", value: at("/t"), maxTags: 0 }),
    one({ component: "TagInput", value: at("/t"), maxTags: 101 }),
    one({ component: "TagInput", value: at("/t"), colors: ["red"] }),
    one({ component: "RangeSlider", value: at("/r"), max: 10 }),
    one({ component: "RangeSlider", value: at("/r"), min: 0, max: 10, step: -1 }),
    one({ component: "CodeEditor", value: at("/c"), language: "cobol" }),
    one({ component: "CodeEditor", value: at("/c"), rows: 100 }),
    one({ component: "CodeEditor", value: at("/c"), theme: "dark" }),
    one({ component: "MarkdownEditor", value: at("/m"), rows: 1 }),
    one({ component: "MarkdownEditor", value: at("/m"), toolbar: false }),
  ];
  for (const bad of refused) {
    const made = build(bad, {});
    assert.ok(made.errors.length > 0, JSON.stringify(bad));
    made.processor.dispose();
  }
});

test("a Switch, a segment and a radio write what was picked; arrows move a radio group's choice", async () => {
  const view = await draw(ALL, ALL_DATA);
  await click(view.host.querySelector('[role="switch"]')!);
  assert.equal(view.data("/on"), true);
  await click(Array.from(view.host.querySelectorAll('[role="radio"]')).find((r) => r.textContent === "Board")!);
  assert.equal(view.data("/mode"), "board");
  const sizes = view.host.querySelectorAll('[role="radiogroup"]')[1];
  const m = Array.from(sizes.querySelectorAll('[role="radio"]')).find((r) => r.textContent === "m") as HTMLElement;
  assert.equal(m.tabIndex, 0);
  m.focus();
  await key(m, "ArrowRight");
  assert.equal(view.data("/size"), "l");
  await key(document.activeElement!, "Home");
  assert.equal(view.data("/size"), "s");
  await view.done();
});

test("a stepper steps from the keyboard and stops at its limits; what is typed is snapped on Enter", async () => {
  const view = await draw(ALL, ALL_DATA);
  const box = view.host.querySelector('[role="spinbutton"]')!;
  await key(box, "ArrowUp");
  assert.equal(view.data("/count"), 3);
  await key(box, "End");
  assert.equal(view.data("/count"), 5);
  await key(box, "ArrowUp");
  assert.equal(view.data("/count"), 5);
  await typeInto(box, "0");
  await key(box, "Enter");
  assert.equal(view.data("/count"), 1);
  await view.done();
});

test("a tag is added on Enter, once, and Backspace in the empty box takes the last off", async () => {
  const view = await draw(ALL, ALL_DATA);
  const box = view.host.querySelector('[role="combobox"]')!;
  await typeInto(box, "Security");
  await key(box, "Enter");
  assert.deepEqual(view.data("/labels"), ["docs", "security"]);
  await typeInto(box, "DOCS");
  await key(box, "Enter");
  assert.deepEqual(view.data("/labels"), ["docs", "security"]);
  await typeInto(box, "");
  await key(box, "Backspace");
  assert.deepEqual(view.data("/labels"), ["docs"]);
  await click(view.host.querySelector('[aria-label="Remove docs"]')!);
  assert.deepEqual(view.data("/labels"), []);
  await view.done();
});

test("a range slider's handles snap to the step and never cross", async () => {
  const view = await draw(ALL, ALL_DATA);
  const [low, high] = Array.from(view.host.querySelectorAll('input[type="range"]'));
  await typeInto(low, "42");
  assert.deepEqual(view.data("/price"), [40, 60]);
  await typeInto(low, "90");
  assert.deepEqual(view.data("/price"), [60, 60]);
  await typeInto(high, "100");
  assert.deepEqual(view.data("/price"), [60, 100]);
  await view.done();
});

test("dates write ISO text inside min and max; a range's pickers stop at each other, and a reversed one is said, not swapped", async () => {
  const view = await draw(ALL, ALL_DATA);
  const when = view.host.querySelector('input[type="datetime-local"]')!;
  await typeInto(when, "2026-06-01T09:15");
  assert.equal(view.data("/when"), "2026-06-01T09:15:00");
  // Past max: not written while typing, held to max on leaving.
  await typeInto(when, "2027-01-01T00:00");
  assert.equal(view.data("/when"), "2026-06-01T09:15:00");
  await act(async () => void when.dispatchEvent(new FocusEvent("focusout", { bubbles: true })));
  assert.equal(view.data("/when"), "2026-12-31T23:59:00");
  const [start, end] = Array.from(view.host.querySelectorAll('input[type="date"]'));
  const bounds = (el: Element) => [el.getAttribute("min"), el.getAttribute("max")];
  // Each picker offers only days that keep the range the right way round.
  assert.deepEqual(bounds(start), ["2026-01-01", "2026-03-10"]);
  assert.deepEqual(bounds(end), ["2026-03-01", "2026-12-31"]);
  const hint = () => view.host.textContent ?? "";
  // Half typed: the field reads "" with badInput, and nothing is written (never end: "").
  Object.defineProperty(end, "validity", { configurable: true, get: () => ({ badInput: true }) });
  await typeInto(end, "");
  assert.deepEqual(view.data("/span"), { start: "2026-03-01", end: "2026-03-10" });
  await typeInto(end, "2026-05-20");
  assert.deepEqual(view.data("/span"), { start: "2026-03-01", end: "2026-05-20" });
  // Emptied for real: written as "".
  Object.defineProperty(end, "validity", { configurable: true, get: () => ({ badInput: false }) });
  await typeInto(end, "");
  assert.deepEqual(view.data("/span"), { start: "2026-03-01", end: "" });
  await typeInto(end, "2026-05-20");
  assert.deepEqual(view.data("/span"), { start: "2026-03-01", end: "2026-05-20" });
  // Typed past the other end: kept as typed, the other end untouched, and said.
  await typeInto(end, "2026-02-01");
  assert.deepEqual(view.data("/span"), { start: "2026-03-01", end: "2026-02-01" });
  assert.match(hint(), /To is before From\./);
  assert.equal(start.getAttribute("aria-invalid"), "true");
  assert.equal(end.getAttribute("aria-invalid"), "true");
  // Put right from either end: the hint goes.
  await typeInto(start, "2026-01-15");
  assert.deepEqual(view.data("/span"), { start: "2026-01-15", end: "2026-02-01" });
  assert.doesNotMatch(hint(), /is before/);
  assert.equal(end.getAttribute("aria-invalid"), null);
  await view.done();
});

test("a check's message waits until its field is touched or the surface is submitted, with aria-invalid in step", async () => {
  const required = (path: string, message: string) => [{ condition: { "@call": "required", args: { value: at(path) } }, message }];
  const components: Components = [
    { id: "root", component: "Column", children: ["region", "labels", "send"] },
    { id: "region", component: "Select", label: "Region", value: at("/region"), options: at("/regions"), searchable: true, "@checks": required("/region", "Pick a region") },
    { id: "labels", component: "TagInput", label: "Labels", value: at("/labels"), "@checks": required("/labels", "Add a label") },
    { id: "send", component: "Button", child: "send_label", action: { event: { name: "send" } } },
    { id: "send_label", component: "Text", text: "Send" },
  ];
  const view = await draw(components, { region: "", regions: ["eu", "us"], labels: [] });
  const text = () => view.host.textContent ?? "";
  const trigger = view.host.querySelector('[aria-haspopup="listbox"]')!;
  const tags = view.host.querySelector('input[role="combobox"]')!;
  // At rest: no message, nothing marked invalid.
  assert.doesNotMatch(text(), /Pick a region|Add a label/);
  assert.equal(trigger.getAttribute("aria-invalid"), null, "the Select at rest");
  assert.equal(tags.getAttribute("aria-invalid"), null, "the TagInput at rest");
  // Leaving the tag box touches it alone.
  await act(async () => void tags.dispatchEvent(new FocusEvent("focusout", { bubbles: true })));
  assert.match(text(), /Add a label/);
  assert.equal(tags.getAttribute("aria-invalid"), "true");
  assert.doesNotMatch(text(), /Pick a region/);
  // Submitting the surface shows every check left failing.
  await click(Array.from(view.host.querySelectorAll("button")).find((b) => b.textContent === "Send")!);
  assert.match(text(), /Pick a region/);
  assert.equal(trigger.getAttribute("aria-invalid"), "true");
  await view.done();
});

test("TagInput suggestions float over what follows, and a Select's menu is as wide as its trigger", async () => {
  const view = await draw(ALL, ALL_DATA);
  const tags = view.host.querySelector('input[role="combobox"]')!;
  await act(async () => void tags.dispatchEvent(new FocusEvent("focusin", { bubbles: true })));
  const list = view.host.querySelector('[role="listbox"]:not([hidden])')!;
  assert.ok(list, "the suggestions open");
  // Anchored in the TagInput's own field, beside the box (the style takes it out of the flow).
  assert.ok(list.parentElement!.contains(tags));
  const trigger = view.host.querySelector<HTMLButtonElement>('[aria-haspopup="listbox"]')!;
  Object.defineProperty(trigger, "offsetWidth", { configurable: true, get: () => 412 });
  await click(trigger);
  const panel = document.querySelector<HTMLElement>('[data-menu-layer] input[type="search"]')!.parentElement!;
  assert.equal(panel.style.minWidth, "412px");
  await view.done();
});

test("a searchable Select filters its bound options and writes the one picked; a multiple one a list", async () => {
  const view = await draw(ALL, ALL_DATA);
  await click(view.host.querySelector('[aria-haspopup="listbox"]')!);
  const search = document.querySelector('input[type="search"]')!;
  await typeInto(search, "virg");
  const shown = Array.from(document.querySelectorAll('[role="option"]'), (o) => o.textContent);
  assert.deepEqual(shown, ["Virginia"]);
  await key(search, "Enter");
  assert.equal(view.data("/region"), "us-east-1");
  await view.done();

  const multi = await draw(one({ component: "Select", label: "Notify", value: at("/who"), multiple: true, options: ["Sam", "Robin", "Alex"].map((value) => ({ value })) }), { who: ["Alex"] });
  await click(multi.host.querySelector('[aria-haspopup="listbox"]')!);
  await click(Array.from(document.querySelectorAll('[role="option"]')).find((o) => o.textContent === "Sam")!);
  assert.deepEqual(multi.data("/who"), ["Sam", "Alex"]);
  await multi.done();
});

test("an editor writes what is typed; one not bound is read-only and writes nothing", async () => {
  const view = await draw(ALL, ALL_DATA);
  const code = view.host.querySelector("textarea[spellcheck]")!;
  await typeInto(code, "select 2;");
  assert.equal(view.data("/query"), "select 2;");
  await typeInto(view.host.querySelector('textarea[aria-label="Notes"]')!, "# Done");
  assert.equal(view.data("/notes"), "# Done");
  await view.done();

  const fixed = await draw(one({ component: "CodeEditor", value: "const x = 1;", language: "typescript" }), {});
  assert.equal((fixed.host.querySelector("textarea") as HTMLTextAreaElement).readOnly, true);
  await fixed.done();
});
