import assert from "node:assert/strict";
import { test } from "node:test";

import { l10n } from "../renderer/l10n.ts";
import { editMenuItems, type EditItem, type EditParams } from "./editMenuItems.ts";

const allFlags = { canUndo: true, canRedo: true, canCut: true, canCopy: true, canPaste: true, canSelectAll: true };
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
  editFlags: { ...allFlags, canUndo: false, canRedo: false, canCut: false, canCopy: false, canPaste: false, canSelectAll: false },
  ...more,
});
/** Each row as a short word: its role, its label, or `-` for a rule. */
const rows = (items: EditItem[]) => items.map((item) => ("separator" in item ? "-" : "role" in item ? item.role : item.label));

test("a right-click on plain page with nothing selected shows no menu", () => {
  assert.deepEqual(editMenuItems(params(), true), []);
});

test("a text field has the platform's edit roles, Paste and Match Style only on macOS", () => {
  const field = params({ isEditable: true, editFlags: allFlags });
  assert.deepEqual(rows(editMenuItems(field, true)), ["undo", "redo", "-", "cut", "copy", "paste", "pasteAndMatchStyle", "selectAll"]);
  assert.deepEqual(rows(editMenuItems(field, false)), ["undo", "redo", "-", "cut", "copy", "paste", "selectAll"]);
});

test("an edit role is disabled when the field cannot do it", () => {
  const items = editMenuItems(params({ isEditable: true, editFlags: { ...allFlags, canUndo: false, canCut: false } }), false);
  const enabled = Object.fromEntries(items.flatMap((item) => ("role" in item ? [[item.role, item.enabled]] : [])));
  assert.deepEqual(enabled, { undo: false, redo: true, cut: false, copy: true, paste: true, selectAll: true });
});

test("selected text offers Look Up on macOS, a search and Copy", () => {
  const selected = params({ selectionText: "  hello\n world  ", editFlags: { ...allFlags, canCopy: true } });
  assert.deepEqual(rows(editMenuItems(selected, true)), [l10n.editMenu.lookUp("hello world"), l10n.editMenu.searchGoogle, "-", "copy"]);
  assert.deepEqual(rows(editMenuItems(selected, false)), [l10n.editMenu.searchGoogle, "-", "copy"]);
  const search = editMenuItems(selected, false)[0];
  assert.ok("action" in search);
  assert.deepEqual(search.action, { kind: "search", text: "hello\n world" });
});

test("a long selection is shortened in the Look Up row", () => {
  const [lookUp] = editMenuItems(params({ selectionText: "a".repeat(40) }), true);
  assert.ok("label" in lookUp);
  assert.equal(lookUp.label, l10n.editMenu.lookUp(`${"a".repeat(30)}…`));
});

test("a misspelled word leads with the guesses and Add to Dictionary", () => {
  const items = editMenuItems(params({ isEditable: true, misspelledWord: "teh", dictionarySuggestions: ["the", "ten"], editFlags: allFlags }), false);
  assert.deepEqual(rows(items).slice(0, 4), ["the", "ten", l10n.editMenu.addToDictionary, "-"]);
  assert.ok("action" in items[0]);
  assert.deepEqual(items[0].action, { kind: "replaceMisspelling", word: "the" });
  assert.ok("action" in items[2]);
  assert.deepEqual(items[2].action, { kind: "addToDictionary", word: "teh" });
});

test("a misspelled word with no guesses says so", () => {
  const items = editMenuItems(params({ isEditable: true, misspelledWord: "qzxv", editFlags: allFlags }), false);
  assert.deepEqual(items[0], { label: l10n.editMenu.noGuesses, enabled: false });
});

test("a web link can be opened or copied; any other only copied", () => {
  assert.deepEqual(rows(editMenuItems(params({ linkURL: "https://example.com" }), true)), [l10n.editMenu.openLink, l10n.editMenu.copyLink]);
  assert.deepEqual(rows(editMenuItems(params({ linkURL: "mailto:a@b.c" }), true)), [l10n.editMenu.copyLink]);
});

test("an image can be copied where it was clicked, and saved when it is a web or data address", () => {
  const web = editMenuItems(params({ mediaType: "image", srcURL: "https://example.com/a.png" }), true);
  assert.deepEqual(rows(web), [l10n.editMenu.copyImage, l10n.editMenu.saveImage]);
  assert.ok("action" in web[0]);
  assert.deepEqual(web[0].action, { kind: "copyImage", x: 10, y: 20 });
  assert.deepEqual(rows(editMenuItems(params({ mediaType: "image", srcURL: "cs-file://x/a.png" }), true)), [l10n.editMenu.copyImage]);
});
