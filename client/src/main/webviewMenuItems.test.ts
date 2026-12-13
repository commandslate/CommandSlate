import assert from "node:assert/strict";
import { test } from "node:test";

import { l10n } from "../renderer/l10n.ts";
import type { EditParams } from "./editMenuItems.ts";
import { webviewMenuItems, type PageItem, type PageState } from "./webviewMenuItems.ts";

const none = { canUndo: false, canRedo: false, canCut: false, canCopy: false, canPaste: false, canSelectAll: false };
const params = (more: Partial<EditParams> = {}): EditParams => ({
  x: 10,
  y: 20,
  isEditable: false,
  selectionText: "",
  misspelledWord: "",
  dictionarySuggestions: [],
  linkURL: "",
  mediaType: "none",
  srcURL: "",
  editFlags: none,
  ...more,
});
const page = (more: Partial<PageState> = {}): PageState => ({ canGoBack: true, canGoForward: false, pageURL: "https://example.com/a", ...more });
const rows = (items: PageItem[]) => items.map((item) => ("separator" in item ? "-" : "role" in item ? item.role : item.label));
const t = l10n.pageMenu;

test("a right-click on a plain page has its navigation, address and Inspect Element", () => {
  assert.deepEqual(rows(webviewMenuItems(params(), page(), true)), [t.back, t.forward, t.reload, "-", t.copyPageAddress, t.inspect]);
});

test("Back and Forward follow the page's history", () => {
  const items = webviewMenuItems(params(), page({ canGoBack: false, canGoForward: true }), true);
  const enabled = (label: string) => {
    const item = items.find((row) => "action" in row && row.label === label);
    return item && "action" in item ? item.enabled : undefined;
  };
  assert.equal(enabled(t.back), false);
  assert.equal(enabled(t.forward), true);
});

test("a page that is not on the web has no address to copy", () => {
  assert.deepEqual(rows(webviewMenuItems(params(), page({ pageURL: "about:blank" }), true)), [t.back, t.forward, t.reload, "-", t.inspect]);
});

test("a web link opens in the page itself, before the edit menu's link rows", () => {
  const items = rows(webviewMenuItems(params({ linkURL: "https://example.com/b" }), page(), true));
  assert.deepEqual(items.slice(0, 4), [t.openLinkHere, l10n.editMenu.openLink, l10n.editMenu.copyLink, "-"]);
});

test("Inspect Element inspects where the click was", () => {
  const inspect = webviewMenuItems(params({ x: 3, y: 4 }), page(), true).at(-1);
  assert.deepEqual(inspect && "action" in inspect ? inspect.action : null, { kind: "inspect", x: 3, y: 4 });
});
