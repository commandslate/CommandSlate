import assert from "node:assert/strict";
import { test } from "node:test";

import { MENU_ICON_MAX_LENGTH } from "../shared/bridge.ts";
import { checkIcon, checkItems } from "./contextMenuItems.ts";

const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAAAAA==";

test("rows and separators come through as typed, unknown fields left behind", () => {
  assert.deepEqual(checkItems([{ type: "item", id: "0", label: "Open", enabled: true, extra: "x" }, { type: "separator", label: "x" }, { type: "item", id: "1", label: "Off", enabled: false, sublabel: "Why", checked: true }]), [
    { type: "item", id: "0", label: "Open", enabled: true },
    { type: "separator" },
    { type: "item", id: "1", label: "Off", enabled: false, sublabel: "Why", checked: true },
  ]);
});

test("anything that is not rows is refused whole", () => {
  assert.equal(checkItems("rows"), null);
  assert.equal(checkItems([null]), null);
  assert.equal(checkItems([{ type: "item", id: 1, label: "A" }]), null);
  assert.equal(checkItems([{ type: "item", id: "0", label: "A", submenu: "x" }]), null);
  const deep = (n: number): unknown => (n === 0 ? [] : [{ type: "item", id: "0", label: "A", submenu: deep(n - 1) }]);
  assert.ok(checkItems(deep(4)));
  assert.equal(checkItems(deep(5)), null);
});

test("a PNG data URL icon is kept, on rows and in submenus", () => {
  assert.deepEqual(checkItems([{ type: "item", id: "0", label: "A", enabled: true, icon: PNG, submenu: [{ type: "item", id: "1", label: "B", icon: PNG }] }]), [
    { type: "item", id: "0", label: "A", enabled: true, icon: PNG, submenu: [{ type: "item", id: "1", label: "B", enabled: true, icon: PNG }] },
  ]);
});

test("an icon that is not a small base64 PNG data URL is dropped, its row kept", () => {
  for (const icon of [
    42,
    "",
    "https://example.com/a.png",
    "file:///etc/passwd",
    "data:image/svg+xml;base64,PHN2Zz4=",
    "data:image/png,raw",
    "data:image/png;base64,abc def",
    "data:image/png;base64,abc\n",
    "data:image/png;base64,",
    `data:image/png;base64,${"A".repeat(MENU_ICON_MAX_LENGTH)}`,
  ]) {
    assert.equal(checkIcon(icon), undefined, String(icon).slice(0, 40));
    assert.deepEqual(checkItems([{ type: "item", id: "0", label: "A", icon }]), [{ type: "item", id: "0", label: "A", enabled: true }]);
  }
  assert.equal(checkIcon(PNG), PNG);
});

test("an accelerator is kept only as one letter or digit", () => {
  const row = (accelerator: unknown) => checkItems([{ type: "item", id: "0", label: "Archive", accelerator }])?.[0];
  assert.deepEqual(row("A"), { type: "item", id: "0", label: "Archive", enabled: true, accelerator: "A" });
  for (const bad of ["CmdOrCtrl+Q", "a", "", 4]) assert.equal((row(bad) as { accelerator?: string }).accelerator, undefined, String(bad));
});
