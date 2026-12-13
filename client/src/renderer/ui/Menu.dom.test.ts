import "../test/dom.ts";

import assert from "node:assert/strict";
import { afterEach, test } from "node:test";

import { act, createElement, StrictMode, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";

import { APP_WINDOW_CAPABILITIES, type NativeMenuItem } from "../../shared/bridge.ts";
import { settingOf } from "../lib/settingValues.ts";
import { ContextMenu, Menu, MenuItem, MenuSeparator, MenuSub, setMenuStyle } from "./Menu.tsx";

// Children go in as createElement's own arguments, which its typing does not see as the required `children` prop.
const h = (type: unknown, props: object | null, ...children: ReactNode[]) => createElement(type as (props: object) => ReactNode, props, ...children);

/** What the native menu was asked to show, and the answer it gives (a row's id, or null for a dismissal). */
const shown: { items: NativeMenuItem[]; x: number; y: number }[] = [];
let answer: string | null = null;

/** A window that can pop native menus or not; menu style "system" by default here, so a capable window's menus are native. */
function bridge(nativeMenus: boolean, menuStyle = "system") {
  setMenuStyle(menuStyle);
  Object.assign(window, {
    commandslate: {
      capabilities: { ...APP_WINDOW_CAPABILITIES, nativeMenus },
      showContextMenu: async (items: NativeMenuItem[], x: number, y: number) => (shown.push({ items, x, y }), answer),
    },
  });
}

let root: Root | null = null;
afterEach(async () => {
  await act(() => root?.unmount());
  root = null;
  shown.length = 0;
  document.body.innerHTML = "";
});

async function open(children: ReactNode, onClose: () => void) {
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root!.render(h(StrictMode, null, h(ContextMenu, { at: { x: 40, y: 60 }, onClose }, children))));
}

// First in the file, before anything calls setMenuStyle: what a menu is before App.tsx's effect runs.
test("before the menu style is known, a window that can pop native menus draws them on the page", async () => {
  Object.assign(window, { commandslate: { capabilities: { ...APP_WINDOW_CAPABILITIES, nativeMenus: true }, showContextMenu: async () => null } });
  await open(h(MenuItem, { onClick: () => {}, "data-action": "a" }, "A"), () => {});
  assert.ok(document.querySelector("[role=menu] [data-action=a]"));
});

test("with no menu style saved, menus are themed even where native menus are available", async () => {
  bridge(true, settingOf({}, "menuStyle"));
  await open(h(MenuItem, { onClick: () => {}, "data-action": "a" }, "A"), () => {});
  assert.equal(shown.length, 0);
  assert.ok(document.querySelector("[role=menu] [data-action=a]"));
});

test("a saved \"themed\" draws menus on the page, and a saved \"system\" pops the OS's own", async () => {
  bridge(true, settingOf({ menuStyle: "themed" }, "menuStyle"));
  await open(h(MenuItem, { onClick: () => {}, "data-action": "a" }, "A"), () => {});
  assert.equal(shown.length, 0);
  await act(() => root?.unmount());
  document.body.innerHTML = "";

  bridge(true, settingOf({ menuStyle: "system" }, "menuStyle"));
  answer = null;
  await open(h(MenuItem, { onClick: () => {}, "data-action": "a" }, "A"), () => {});
  assert.equal(document.querySelector("[role=menu]"), null);
  assert.equal(shown.length, 1);
});

test("with native menus the ContextMenu draws nothing, asks once, then runs the chosen item and onClose", async () => {
  bridge(true);
  answer = "1";
  const ran: string[] = [];
  await open([h(MenuItem, { key: "a", onClick: () => ran.push("a") }, "A"), h(MenuSeparator, { key: "s" }), h(MenuItem, { key: "b", onClick: () => ran.push("b") }, "B")], () => ran.push("close"));
  assert.equal(document.querySelector("[role=menu]"), null);
  assert.equal(shown.length, 1, "StrictMode's second effect run must not pop the menu again");
  assert.deepEqual(shown[0], { items: [{ type: "item", id: "0", label: "A", enabled: true }, { type: "separator" }, { type: "item", id: "1", label: "B", enabled: true }], x: 40, y: 60 });
  assert.deepEqual(ran, ["b", "close"]);
});

test("a MenuSub becomes a native submenu, its rows' ids running their own items, and an empty one is left off", async () => {
  bridge(true);
  answer = "2";
  const ran: string[] = [];
  await open(
    [
      h(MenuItem, { key: "a", onClick: () => ran.push("a") }, "A"),
      h(MenuSub, { key: "repos", label: "Repos" }, h(MenuSub, { label: "api" }, h(MenuItem, { onClick: () => ran.push("api-new") }, "New"), h(MenuSeparator, null), h(MenuItem, { onClick: () => ran.push("api-copy") }, "Copy"), h(MenuSeparator, null))),
      h(MenuSub, { key: "none", label: "None" }),
    ],
    () => ran.push("close"),
  );
  assert.deepEqual(shown[0].items, [
    { type: "item", id: "0", label: "A", enabled: true },
    {
      type: "item",
      id: "sub-1",
      label: "Repos",
      enabled: true,
      submenu: [{ type: "item", id: "sub-2", label: "api", enabled: true, submenu: [{ type: "item", id: "3", label: "New", enabled: true }, { type: "separator" }, { type: "item", id: "4", label: "Copy", enabled: true }] }],
    },
  ]);
  assert.deepEqual(ran, ["close"], "a submenu's own id runs nothing");
});

test("a native submenu's row runs its item", async () => {
  bridge(true);
  answer = "1";
  const ran: string[] = [];
  await open(h(MenuSub, { label: "Repos" }, h(MenuItem, { onClick: () => ran.push("new") }, "New")), () => ran.push("close"));
  assert.deepEqual(ran, ["new", "close"]);
});

test("on the page a MenuSub opens its rows on a click without shutting the menu, and a row's click shuts it", async () => {
  bridge(false);
  const ran: string[] = [];
  await open(h(MenuSub, { label: "Repos", "data-action": "repos" }, h(MenuItem, { onClick: () => ran.push("new"), "data-action": "new" }, "New")), () => ran.push("close"));
  assert.equal(document.querySelector("[data-action=new]"), null);
  await act(async () => (document.querySelector("[data-action=repos]") as HTMLElement).click());
  assert.deepEqual(ran, []);
  await act(async () => (document.querySelector("[data-action=new]") as HTMLElement).click());
  assert.deepEqual(ran, ["new", "close"]);
});

test("on the page only one MenuSub of a level is open: opening a sibling shuts it, by a click at once or by pointing a moment later", async () => {
  bridge(false);
  const sub = (name: string) => h(MenuSub, { key: name, label: name, "data-action": name }, h(MenuItem, { onClick: () => {}, "data-action": `${name}-new` }, "New"));
  await open([sub("one"), sub("two"), h(MenuItem, { key: "plain", onClick: () => {}, "data-action": "plain" }, "Plain")], () => {});
  const row = (name: string) => document.querySelector(`[data-action=${name}]`) as HTMLElement;
  const shownRows = () => ["one-new", "two-new"].filter((name) => document.querySelector(`[data-action=${name}]`));
  const point = (from: HTMLElement, to: HTMLElement) =>
    act(async () => {
      from.dispatchEvent(new MouseEvent("mouseout", { bubbles: true, relatedTarget: to }));
      to.dispatchEvent(new MouseEvent("mouseover", { bubbles: true, relatedTarget: from }));
    });
  const wait = (ms: number) => act(() => new Promise((resolve) => setTimeout(resolve, ms)));

  await act(async () => row("one").click());
  assert.deepEqual(shownRows(), ["one-new"]);
  await act(async () => row("two").click());
  assert.deepEqual(shownRows(), ["two-new"]);

  await point(row("two"), row("one"));
  assert.deepEqual(shownRows(), ["two-new"], "crossing a sibling keeps the open one for a moment");
  await wait(150);
  assert.deepEqual(shownRows(), ["one-new"]);

  await point(row("one"), row("plain"));
  await wait(250);
  assert.deepEqual(shownRows(), []);
});

test("a dismissed native menu runs only onClose", async () => {
  bridge(true);
  answer = null;
  const ran: string[] = [];
  await open(h(MenuItem, { onClick: () => ran.push("a") }, "A"), () => ran.push("close"));
  assert.deepEqual(ran, ["close"]);
});

test("a child it cannot map warns and draws the page's menu, every item kept", async (t) => {
  bridge(true);
  const warn = t.mock.method(console, "warn", () => {});
  function Custom() {
    return h("div", { "data-part": "custom" }, "custom");
  }
  await open([h(MenuItem, { key: "a", onClick: () => {}, "data-action": "a" }, "A"), h(Custom, { key: "c" })], () => {});
  assert.equal(shown.length, 0);
  assert.equal(warn.mock.callCount() > 0, true);
  assert.ok(document.querySelector("[role=menu] [data-action=a]"));
  assert.ok(document.querySelector("[role=menu] [data-part=custom]"));
});

test("without native menus (a tab, Linux, the e2e harness) it draws the page's menu", async () => {
  bridge(false);
  await open(h(MenuItem, { onClick: () => {}, "data-action": "a" }, "A"), () => {});
  assert.equal(shown.length, 0);
  assert.ok(document.querySelector("[role=menu] [data-action=a]"));
});

test("an icon that cannot be drawn in time leaves its row bare, and the menu still opens", async () => {
  bridge(true);
  answer = null;
  await open(h(MenuItem, { onClick: () => {}, icon: h("svg", { viewBox: "0 0 24 24" }, h("path", { d: "M0 0" })) }, "A"), () => {});
  await act(() => new Promise((resolve) => setTimeout(resolve, 300)));
  assert.equal(shown.length, 1);
  assert.equal(shown[0].items[0].type === "item" && shown[0].items[0].label, "A");
});

/** A dropdown Menu whose trigger reports its open state; its anchor laid out at [rect]. */
async function dropdown(props: object, children: (close: () => void) => ReactNode, rect = { left: 100, right: 180, top: 20, bottom: 44 }) {
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  const trigger = (isOpen: boolean, toggle: () => void) => h("button", { "data-part": "trigger", "data-open": String(isOpen), onClick: toggle }, "More");
  await act(async () => root!.render(h(StrictMode, null, h(Menu, { trigger, ...props, children }))));
  const anchor = document.querySelector("[data-menu-anchor]") as HTMLElement;
  anchor.getBoundingClientRect = () => ({ ...rect, x: rect.left, y: rect.top, width: rect.right - rect.left, height: rect.bottom - rect.top, toJSON: () => ({}) }) as DOMRect;
  return { click: () => act(async () => (document.querySelector("[data-part=trigger]") as HTMLElement).click()), isOpen: () => document.querySelector("[data-part=trigger]")?.getAttribute("data-open") === "true" };
}

const rows = (ran: string[]) => (close: () => void) => [
  h(MenuItem, { key: "a", onClick: () => ran.push("a") }, "A"),
  h(MenuSeparator, { key: "s" }),
  h(MenuItem, { key: "b", onClick: () => (ran.push("b"), close()) }, "B"),
];

test("with native menus a dropdown of items pops the OS's menu under the trigger's left edge, runs the choice and closes", async () => {
  bridge(true);
  answer = "0";
  const ran: string[] = [];
  const menu = await dropdown({}, rows(ran));
  await menu.click();
  assert.equal(document.querySelector("[data-menu-layer]"), null);
  assert.equal(shown.length, 1, "StrictMode's second effect run must not pop the menu again");
  assert.deepEqual(shown[0], { items: [{ type: "item", id: "0", label: "A", enabled: true }, { type: "separator" }, { type: "item", id: "1", label: "B", enabled: true }], x: 100, y: 48 });
  assert.deepEqual(ran, ["a"]);
  assert.equal(menu.isOpen(), false);
  // It opens again, natively, on the next click.
  answer = null;
  await menu.click();
  assert.equal(shown.length, 2);
  assert.deepEqual(ran, ["a"]);
  assert.equal(menu.isOpen(), false);
});

test("an `up` or `right` dropdown pops from the trigger's top, at its left edge", async () => {
  bridge(true);
  answer = null;
  const menu = await dropdown({ up: true, right: true }, rows([]));
  await menu.click();
  assert.deepEqual([shown[0].x, shown[0].y], [100, 20]);
});

test("openRequests opens a native dropdown too", async () => {
  bridge(true);
  answer = "1";
  const ran: string[] = [];
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  const render = (openRequests: number) => root!.render(h(Menu, { trigger: () => h("span", null, "t"), openRequests, children: rows(ran) }));
  await act(async () => render(0));
  assert.equal(shown.length, 0);
  await act(async () => render(1));
  assert.equal(shown.length, 1);
  assert.deepEqual(ran, ["b"]);
});

test("a dropdown holding anything else, or a bare one, stays on the page, without a warning", async (t) => {
  bridge(true);
  const warn = t.mock.method(console, "warn", () => {});
  function Search() {
    return h("input", { "data-part": "search" });
  }
  const rich = await dropdown({}, () => [h(Search, { key: "s" }), h(MenuItem, { key: "a", onClick: () => {}, "data-action": "a" }, "A")]);
  await rich.click();
  assert.equal(shown.length, 0);
  assert.ok(document.querySelector("[data-menu-layer] [data-part=search]"));
  assert.ok(document.querySelector("[data-menu-layer] [data-action=a]"));
  assert.equal(rich.isOpen(), true);
  await act(() => root?.unmount());
  document.body.innerHTML = "";
  const bare = await dropdown({ bare: true }, () => h(MenuItem, { onClick: () => {}, "data-action": "a" }, "A"));
  await bare.click();
  assert.equal(shown.length, 0);
  assert.ok(document.querySelector("[data-menu-layer][role=dialog] [data-action=a]"));
  assert.equal(warn.mock.callCount(), 0);
});

test("without native menus a dropdown is drawn on the page", async () => {
  bridge(false);
  const menu = await dropdown({}, rows([]));
  await menu.click();
  assert.equal(shown.length, 0);
  assert.ok(document.querySelector("[data-menu-layer][role=menu]"));
});

test("on the page a row's shortcut letter chooses it, as a click; a modified key or a disabled row's letter does nothing", async () => {
  bridge(false);
  const ran: string[] = [];
  await open([h(MenuItem, { key: "a", onClick: () => ran.push("archive"), shortcut: "a" }, "Archive"), h(MenuItem, { key: "r", onClick: () => ran.push("rename"), shortcut: "r", disabled: true }, "Rename")], () => ran.push("close"));
  const press = (key: string, more: KeyboardEventInit = {}) => act(async () => void window.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, ...more })));
  await press("a", { metaKey: true });
  await press("r");
  assert.deepEqual(ran, []);
  await press("A");
  assert.deepEqual(ran, ["archive", "close"]);
});
