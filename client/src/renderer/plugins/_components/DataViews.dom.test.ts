import "../../test/dom.ts";

import assert from "node:assert/strict";
import { test } from "node:test";

import { A2uiSurface, type ReactCatalogComponent } from "@a2ui/react";
import { MessageProcessor, STRICT_VALIDATION, type ActionPayload, type ProcessableMessage } from "@a2ui/web_core/v1_0";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";

import { deckCatalog } from "../_lib/catalog.ts";
import { createSurfaceOf } from "../_lib/envelope.ts";
import { mediaBindingsOk, pluginSurfaceId } from "../_lib/limits.ts";

type Components = Record<string, unknown>[];

/** [components] over [data] as a panel builds them: the strict processor on the deck catalog, its errors and the actions it sends. */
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
  return { surface: processor.getSurface(pluginSurfaceId("t")), errors, actions };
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
    data: (path: string) => made.surface!.dataModel.get(path),
    click: (el: Element | null | undefined) => act(async () => void (el as HTMLElement).click()),
    key: (el: Element | null | undefined, key: string, more: KeyboardEventInit = {}) =>
      act(async () => void (el as HTMLElement).dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...more }))),
    done: () => act(() => root.unmount()),
  };
}

const settle = () => act(async () => new Promise((r) => setTimeout(r, 0)));
const cells = (host: HTMLElement, column: number) => Array.from(host.querySelectorAll("tbody tr")).map((tr) => tr.querySelectorAll("td")[column]?.textContent);

test("each data component refuses a property it does not declare", () => {
  const bare: Record<string, Record<string, unknown>> = {
    Table: { rows: [], columns: [{ key: "a" }] },
    Tree: { items: [] },
    SortableList: { items: { "@path": "/l" } },
    Board: { columns: [{ id: "a", title: "A" }], cards: { "@path": "/c" } },
    Calendar: {},
  };
  for (const [component, props] of Object.entries(bare)) {
    assert.deepEqual(build([{ id: "root", component, ...props }], { l: [], c: [] }).errors, [], component);
    const { errors } = build([{ id: "root", component, ...props, style: "color: red" }], { l: [], c: [] });
    assert.ok(errors.length > 0, `${component} took an unknown property`);
  }
  // Nested shapes are held too: a column, a row action or a board column with an extra key.
  assert.ok(build([{ id: "root", component: "Table", rows: [], columns: [{ key: "a", width: 9 }] }], {}).errors.length > 0);
  assert.ok(build([{ id: "root", component: "Table", rows: [], columns: [{ key: "a" }], rowActions: [{ label: "x", action: { event: { name: "x" } }, icon: "x" }] }], {}).errors.length > 0);
  assert.ok(build([{ id: "root", component: "Board", columns: [{ id: "a", title: "A", color: "red" }], cards: { "@path": "/c" } }], {}).errors.length > 0);
  assert.ok(build([{ id: "root", component: "Table", rows: [], columns: [{ key: "a" }], pageSize: 1000 }], {}).errors.length > 0);
});

test("a media URL may not read what a data component writes", () => {
  const img = { id: "img", component: "Image", url: { "@path": "/pick" } };
  assert.equal(mediaBindingsOk([{ id: "t", component: "Table", rows: [], columns: [{ key: "a" }], value: { "@path": "/pick" } }, img]), false);
  assert.equal(mediaBindingsOk([{ id: "l", component: "SortableList", items: { "@path": "/pick" } }, img]), false);
  assert.equal(mediaBindingsOk([{ id: "b", component: "Board", columns: [], cards: { "@path": "/pick" } }, img]), false);
  assert.equal(mediaBindingsOk([{ id: "t", component: "Tree", items: [], value: { "@path": "/other" } }, img]), true);
});

const JOBS = {
  jobs: [
    { id: "j1", name: "build", ms: 812 },
    { id: "j2", name: "test", ms: 1404 },
    { id: "j3", name: "lint", ms: 95 },
    { id: "j4", name: "deploy", ms: 2210 },
    { id: "j5", name: "docs", ms: 301 },
    { id: "j6", name: "e2e", ms: 1800 },
  ],
  picked: [],
};
const table = (more: Record<string, unknown> = {}) => [
  {
    id: "root",
    component: "Table",
    rows: { "@path": "/jobs" },
    columns: [
      { key: "name", label: "Job", sortable: true },
      { key: "ms", label: "ms", sortable: true, align: "end" },
    ],
    ...more,
  },
];

test("a table sorts on its header and pages its rows", async () => {
  const view = await draw(table({ pageSize: 5 }), JOBS);
  assert.deepEqual(cells(view.host, 0), ["build", "test", "lint", "deploy", "docs"]);
  const header = view.host.querySelectorAll("th")[1];
  // A sortable header shows it can sort before it is sorted.
  assert.equal(header.getAttribute("aria-sort"), "none");
  assert.ok(header.querySelector("button svg"));
  await view.click(header.querySelector("button"));
  assert.equal(header.getAttribute("aria-sort"), "ascending");
  assert.deepEqual(cells(view.host, 1), ["95", "301", "812", "1,404", "1,800"]);
  await view.click(view.host.querySelector('[aria-label="Next page"]'));
  assert.deepEqual(cells(view.host, 1), ["2,210"]);
  await view.click(header.querySelector("button"));
  assert.equal(header.getAttribute("aria-sort"), "descending");
  // A new sort goes back to the first page.
  assert.deepEqual(cells(view.host, 0), ["deploy", "e2e", "test", "build", "docs"]);
  await view.click(header.querySelector("button"));
  assert.equal(header.getAttribute("aria-sort"), "none");
  assert.deepEqual(cells(view.host, 0), ["build", "test", "lint", "deploy", "docs"]);
  await view.done();
});

test("a table writes its selection and sends a row's action read in that row", async () => {
  const view = await draw(
    table({
      selection: "multiple",
      value: { "@path": "/picked" },
      rowActions: [{ label: "Retry", action: { event: { name: "retry", context: { job: { "@path": "name" }, key: "spoofed" } } } }],
    }),
    JOBS,
  );
  const boxes = view.host.querySelectorAll('tbody [role="checkbox"]');
  await view.click(boxes[1]);
  await view.click(boxes[3]);
  assert.deepEqual(view.data("/picked"), ["j2", "j4"]);
  await view.click(view.host.querySelector('thead [role="checkbox"]'));
  assert.deepEqual(view.data("/picked"), ["j2", "j4", "j1", "j3", "j5", "j6"]);
  await view.click(view.host.querySelectorAll('[aria-label^="Retry"]')[2]);
  await settle();
  assert.equal(view.actions.length, 1);
  assert.equal(view.actions[0].name, "retry");
  assert.deepEqual(view.actions[0].context, { job: "lint", key: "j3", index: 2 });
  await view.done();
});

test("a single-selection table writes the one key picked", async () => {
  const view = await draw(table({ selection: "single", value: { "@path": "/picked" } }), JOBS);
  await view.click(view.host.querySelectorAll('[role="radio"]')[4]);
  assert.equal(view.data("/picked"), "j5");
  // A click on the row picks it too.
  await view.click(view.host.querySelectorAll("tbody tr")[0].querySelector("td:nth-child(2)"));
  assert.equal(view.data("/picked"), "j1");
  await view.done();
});

test("a tree opens with the keyboard, writes the node chosen and sends its action in place", async () => {
  const view = await draw(
    [{ id: "root", component: "Tree", items: { "@path": "/files" }, value: { "@path": "/file" }, action: { event: { name: "open", context: { label: { "@path": "label" } } } } }],
    { files: [{ id: "src", label: "src", children: [{ id: "app", label: "app.ts" }] }, { id: "readme", label: "README.md" }], file: "" },
  );
  const items = () => Array.from(view.host.querySelectorAll('[role="treeitem"]'));
  assert.equal(items().length, 2);
  await view.key(items()[0], "ArrowRight");
  assert.equal(items()[0].getAttribute("aria-expanded"), "true");
  assert.equal(items().length, 3);
  await view.key(items()[0], "ArrowRight");
  assert.equal(document.activeElement, items()[1]);
  await view.key(items()[1], "Enter");
  await settle();
  assert.equal(view.data("/file"), "app");
  assert.deepEqual(view.actions[0].context, { label: "app.ts", id: "app" });
  await view.key(items()[1], "ArrowLeft");
  assert.equal(document.activeElement, items()[0]);
  await view.key(items()[0], "ArrowLeft");
  assert.equal(items().length, 2);
  await view.done();
});

test("a sortable list reorders from the keyboard and sends from and to", async () => {
  const view = await draw(
    [{ id: "root", component: "SortableList", items: { "@path": "/steps" }, action: { event: { name: "reordered" } } }],
    { steps: [{ label: "Bump" }, { label: "Notes" }, { label: "Tag" }] },
  );
  const handles = () => Array.from(view.host.querySelectorAll("button"));
  await view.key(handles()[0], " ");
  assert.equal(handles()[0].getAttribute("aria-pressed"), "true");
  await view.key(handles()[0], "ArrowDown");
  await view.key(document.activeElement, "ArrowDown");
  // Nothing is written while it is carried.
  assert.deepEqual(view.data("/steps").map((s: { label: string }) => s.label), ["Bump", "Notes", "Tag"]);
  await view.key(document.activeElement, " ");
  await settle();
  assert.deepEqual(view.data("/steps").map((s: { label: string }) => s.label), ["Notes", "Tag", "Bump"]);
  assert.deepEqual(view.actions[0].context, { from: 0, to: 2 });
  // Escape puts a carried item back.
  await view.key(handles()[1], "Enter");
  await view.key(document.activeElement, "ArrowUp");
  await view.key(document.activeElement, "Escape");
  assert.deepEqual(view.data("/steps").map((s: { label: string }) => s.label), ["Notes", "Tag", "Bump"]);
  // Alt with an arrow moves at once.
  await view.key(handles()[2], "ArrowUp", { altKey: true });
  assert.deepEqual(view.data("/steps").map((s: { label: string }) => s.label), ["Notes", "Bump", "Tag"]);
  await view.done();
});

test("a board carries a card across columns from the keyboard and reports the move", async () => {
  const view = await draw(
    [
      {
        id: "root",
        component: "Board",
        columns: [
          { id: "todo", title: "To do" },
          { id: "doing", title: "Doing" },
        ],
        cards: { "@path": "/cards" },
        moveAction: { event: { name: "moved", context: { title: { "@path": "title" } } } },
        cardAction: { event: { name: "open" } },
      },
    ],
    { cards: [{ id: "1", title: "Login", column: "todo" }, { id: "2", title: "Logout", column: "todo" }, { id: "3", title: "Audit", column: "doing" }] },
  );
  const card = (title: string) => Array.from(view.host.querySelectorAll("[data-card]")).find((c) => c.textContent === title)!;
  (card("Logout") as HTMLElement).focus();
  await view.key(card("Logout"), " ");
  await view.key(document.activeElement, "ArrowRight");
  assert.equal((document.activeElement as HTMLElement).textContent, "Logout");
  await view.key(document.activeElement, "ArrowDown");
  await view.key(document.activeElement, "Enter");
  await settle();
  assert.deepEqual(view.data("/cards"), [
    { id: "1", title: "Login", column: "todo" },
    { id: "3", title: "Audit", column: "doing" },
    { id: "2", title: "Logout", column: "doing" },
  ]);
  assert.equal(view.actions[0].name, "moved");
  assert.deepEqual(view.actions[0].context, { title: "Logout", card: "2", from: "todo", to: "doing", index: 1 });
  // Enter on a card that is not carried presses it.
  await view.key(card("Login"), "Enter");
  await settle();
  assert.equal(view.actions[1].name, "open");
  assert.deepEqual(view.actions[1].context, { card: "1", column: "todo" });
  await view.done();
});

test("a calendar lays out the month, steps with the keyboard and sends day and event actions", async () => {
  const view = await draw(
    [
      {
        id: "root",
        component: "Calendar",
        date: "2026-12-09",
        events: { "@path": "/events" },
        dayAction: { event: { name: "day" } },
        eventAction: { event: { name: "event", context: { title: { "@path": "title" } } } },
      },
    ],
    { events: [{ id: "e1", title: "Standup", start: "2026-12-09T09:30" }, { id: "e2", title: "Freeze", start: "2026-12-21", end: "2026-12-24", tone: "warning" }] },
  );
  const days = () => Array.from(view.host.querySelectorAll('[role="gridcell"]'));
  assert.equal(days().length, 35);
  const focused = () => days().find((d) => d.getAttribute("tabindex") === "0")!;
  assert.match(focused().getAttribute("aria-label")!, /9.*2026, 1 event/);
  await view.key(focused(), "ArrowDown");
  assert.match(focused().getAttribute("aria-label")!, /16/);
  await view.key(focused(), "Enter");
  await settle();
  assert.deepEqual(view.actions[0].context, { date: "2026-12-16" });
  // The freeze is one bar across its four days, named with them, and counted on each.
  const bars = view.host.querySelectorAll<HTMLElement>('[role="grid"] [aria-label^="Freeze, "]');
  assert.equal(bars.length, 1);
  assert.equal(bars[0].style.getPropertyValue("--span"), "4");
  assert.match(days().find((d) => /23 December|December 23/.test(d.getAttribute("aria-label")!))!.getAttribute("aria-label")!, /1 event/);
  // Under the grid, the focused day's events in full (shown at narrow widths): none on the 16th.
  assert.match(view.host.querySelector("section")!.textContent!, /No events on this day/);
  await view.click(view.host.querySelector('[aria-label$="Standup"]'));
  await settle();
  assert.equal(view.actions[1].name, "event");
  assert.deepEqual(view.actions[1].context, { title: "Standup", event: "e1", date: "2026-12-09" });
  // The week view shows seven days.
  await view.click(Array.from(view.host.querySelectorAll("button")).find((b) => b.textContent === "Week"));
  assert.equal(days().length, 7);
  await view.done();
});
