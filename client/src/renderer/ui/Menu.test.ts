import assert from "node:assert/strict";
import { test } from "node:test";

import { createElement as h, Fragment, type ReactNode } from "react";

import { MenuItem, MenuSeparator, nativeMenuOf, withIcons, type NativeMenu } from "./Menu.tsx";

const noop = () => {};
type ItemProps = Partial<Omit<Parameters<typeof MenuItem>[0], "children">> & { key?: string };
// Children go in as createElement's own arguments, so the cast only lets the props leave them out.
const item = (props: ItemProps, ...children: ReactNode[]) => h(MenuItem as (props: ItemProps) => ReactNode, { onClick: noop, ...props }, ...children);
const rule = () => h(MenuSeparator);

function mapped(children: ReactNode): NativeMenu {
  const out = nativeMenuOf(children);
  assert.ok(!("unmapped" in out), "unmapped" in out ? out.unmapped : "");
  return out;
}

test("items and separators map to native rows, in order, with ids that run their onClick", () => {
  const ran: string[] = [];
  const menu = mapped([item({ onClick: () => ran.push("open") }, "Open"), rule(), item({ onClick: () => ran.push("delete"), danger: true }, "Delete")]);
  assert.deepEqual(menu.items, [{ type: "item", id: "0", label: "Open", enabled: true }, { type: "separator" }, { type: "item", id: "1", label: "Delete", enabled: true }]);
  menu.actions.get("1")?.();
  menu.actions.get("0")?.();
  assert.deepEqual(ran, ["delete", "open"]);
});

test("hint, disabled and checked carry over; icon waits by id for withIcons; danger and hintWarning are dropped", () => {
  const menu = mapped([
    item({ hint: "Nothing to merge", hintWarning: true, disabled: true, icon: h("svg") }, "Merge"),
    item({ checked: true }, "Shown"),
    item({ checked: false }, "Hidden"),
  ]);
  assert.deepEqual(menu.items, [
    { type: "item", id: "0", label: "Merge", sublabel: "Nothing to merge", enabled: false },
    { type: "item", id: "1", label: "Shown", enabled: true, checked: true },
    { type: "item", id: "2", label: "Hidden", enabled: true, checked: false },
  ]);
  assert.deepEqual([...menu.icons.keys()], ["0"]);
});

const PNG = "data:image/png;base64,iVBORw0KGgo=";

test("withIcons puts each drawn icon on its row, and leaves rows without one, or whose icon cannot be drawn, bare", async () => {
  const menu = mapped([item({ icon: h("svg", { id: "a" }) }, "A"), rule(), item({}, "B"), item({ icon: h("svg", { id: "c" }) }, "C")]);
  const drawn: ReactNode[] = [];
  const items = await withIcons(menu, async (icon) => (drawn.push(icon), (icon as { props: { id: string } }).props.id === "a" ? PNG : null));
  assert.equal(drawn.length, 2);
  assert.deepEqual(items, [
    { type: "item", id: "0", label: "A", enabled: true, icon: PNG },
    { type: "separator" },
    { type: "item", id: "1", label: "B", enabled: true },
    { type: "item", id: "2", label: "C", enabled: true },
  ]);
  // The mapped rows are left as they were.
  assert.equal("icon" in menu.items[0], false);
});

test("withIcons does not hold the menu for an icon slower than its wait, nor for one that fails", async () => {
  const menu = mapped([item({ icon: h("svg", { id: "slow" }) }, "Slow"), item({ icon: h("svg", { id: "fast" }) }, "Fast"), item({ icon: h("svg", { id: "bad" }) }, "Bad")]);
  const started = Date.now();
  const items = await withIcons(
    menu,
    (icon) => {
      const id = (icon as { props: { id: string } }).props.id;
      if (id === "slow") return new Promise((resolve) => setTimeout(() => resolve(PNG), 2000).unref());
      if (id === "bad") return Promise.reject(new Error("no"));
      return Promise.resolve(PNG);
    },
    30,
  );
  assert.ok(Date.now() - started < 1000);
  assert.deepEqual(
    items.map((row) => (row.type === "item" ? row.icon : "-")),
    [undefined, PNG, undefined],
  );
});

test("withIcons answers a menu without icons as it is", async () => {
  const menu = mapped([item({}, "A")]);
  assert.equal(await withIcons(menu, () => assert.fail("nothing to draw")), menu.items);
});

test("fragments, nested arrays and false/null/undefined conditionals are walked through", () => {
  const menu = mapped([
    false,
    h(Fragment, null, item({}, "A"), null, h(Fragment, null, [item({ key: "b" }, "B"), [item({ key: "c" }, "C")]])),
    undefined,
    true && item({}, "D"),
  ]);
  assert.deepEqual(
    menu.items.map((row) => (row.type === "item" ? row.label : "-")),
    ["A", "B", "C", "D"],
  );
});

test("a label is the text inside the item, elements and numbers included, spaces collapsed", () => {
  const menu = mapped([item({}, "Merge ", h("code", null, "main"), " into ", h("strong", null, h("em", null, "feature"))), item({}, "Close ", 3, "  tabs\n")]);
  assert.deepEqual(
    menu.items.map((row) => (row.type === "item" ? row.label : "-")),
    ["Merge main into feature", "Close 3 tabs"],
  );
});

test("separators a conditional left at the edges or doubled are dropped", () => {
  const menu = mapped([rule(), false && item({}, "Gone"), item({}, "A"), rule(), null, rule(), item({}, "B"), rule()]);
  assert.deepEqual(
    menu.items.map((row) => row.type),
    ["item", "separator", "item"],
  );
});

test("a child that is not a MenuItem or MenuSeparator cannot be mapped, and says what it was", () => {
  function Custom() {
    return null;
  }
  const custom = nativeMenuOf([item({}, "A"), h(Custom)]);
  assert.ok("unmapped" in custom && custom.unmapped.includes("<Custom>"), JSON.stringify(custom));
  const div = nativeMenuOf([item({}, "A"), h("div", null, "x")]);
  assert.ok("unmapped" in div && div.unmapped.includes("<div>"));
  const text = nativeMenuOf(["loose words", item({}, "A")]);
  assert.ok("unmapped" in text && text.unmapped.includes("loose words"));
});

test("a menu with no items cannot be mapped", () => {
  assert.ok("unmapped" in nativeMenuOf([null, false, rule()]));
});

test("a row's shortcut goes to the native menu as its accelerator, upper case", () => {
  assert.deepEqual(mapped([item({ shortcut: "a" }, "Archive")]).items, [{ type: "item", id: "0", label: "Archive", enabled: true, accelerator: "A" }]);
});
