// What the native edit menu (`editContextMenu.ts`) offers for one right-click.
// Kept apart from Electron's runtime so it can be tested.
import type { ContextMenuParams } from "electron";

import { l10n } from "../renderer/l10n.ts";

/** What a chosen item that has no Electron role does. */
export type EditAction =
  | { kind: "lookUp" }
  | { kind: "search"; text: string }
  | { kind: "replaceMisspelling"; word: string }
  | { kind: "addToDictionary"; word: string }
  | { kind: "copyLink"; url: string }
  | { kind: "openLink"; url: string }
  | { kind: "copyImage"; x: number; y: number }
  | { kind: "saveImage"; url: string };

/** One row: a platform role (its label localised by the OS), a choice of ours, or a rule. */
export type EditItem =
  | { role: "undo" | "redo" | "cut" | "copy" | "paste" | "pasteAndMatchStyle" | "selectAll"; enabled: boolean }
  | { label: string; action: EditAction }
  | { label: string; enabled: false }
  | { separator: true };

/** The parts of Electron's ContextMenuParams the menu reads. */
export type EditParams = Pick<ContextMenuParams, "x" | "y" | "isEditable" | "selectionText" | "misspelledWord" | "dictionarySuggestions" | "linkURL" | "mediaType" | "srcURL"> & {
  editFlags: Pick<ContextMenuParams["editFlags"], "canUndo" | "canRedo" | "canCut" | "canCopy" | "canPaste" | "canSelectAll">;
};

const RULE: EditItem = { separator: true };
const web = (url: string) => /^https?:/i.test(url);
/** A long selection is cut short in the Look Up row, as Safari does. */
const shortened = (text: string) => (text.length > 30 ? `${text.slice(0, 30)}…` : text);

/** The menu for a right-click described by [params]; empty when there is nothing to offer. */
export function editMenuItems(params: EditParams, mac: boolean): EditItem[] {
  const text = l10n.editMenu;
  const flags = params.editFlags;
  const selection = params.selectionText.trim();
  const groups: EditItem[][] = [];

  if (params.isEditable && params.misspelledWord) {
    const guesses = params.dictionarySuggestions.slice(0, 5);
    groups.push([
      ...(guesses.length ? guesses.map((word): EditItem => ({ label: word, action: { kind: "replaceMisspelling", word } })) : [{ label: text.noGuesses, enabled: false as const }]),
      { label: text.addToDictionary, action: { kind: "addToDictionary", word: params.misspelledWord } },
    ]);
  }

  if (selection) {
    const lookUp: EditItem[] = mac ? [{ label: text.lookUp(shortened(selection.replace(/\s+/g, " "))), action: { kind: "lookUp" } }] : [];
    groups.push([...lookUp, { label: text.searchGoogle, action: { kind: "search", text: selection } }]);
  }

  if (params.linkURL) {
    const open: EditItem[] = web(params.linkURL) ? [{ label: text.openLink, action: { kind: "openLink", url: params.linkURL } }] : [];
    groups.push([...open, { label: text.copyLink, action: { kind: "copyLink", url: params.linkURL } }]);
  }

  if (params.mediaType === "image" && params.srcURL) {
    const save: EditItem[] = web(params.srcURL) || params.srcURL.startsWith("data:") ? [{ label: text.saveImage, action: { kind: "saveImage", url: params.srcURL } }] : [];
    groups.push([{ label: text.copyImage, action: { kind: "copyImage", x: params.x, y: params.y } }, ...save]);
  }

  if (params.isEditable) {
    groups.push([
      { role: "undo", enabled: flags.canUndo },
      { role: "redo", enabled: flags.canRedo },
    ]);
    groups.push([
      { role: "cut", enabled: flags.canCut },
      { role: "copy", enabled: flags.canCopy },
      { role: "paste", enabled: flags.canPaste },
      ...(mac ? [{ role: "pasteAndMatchStyle" as const, enabled: flags.canPaste }] : []),
      { role: "selectAll", enabled: flags.canSelectAll },
    ]);
  } else if (selection) {
    groups.push([{ role: "copy", enabled: flags.canCopy }]);
  }

  return groups.flatMap((group, i) => (i ? [RULE, ...group] : group));
}
