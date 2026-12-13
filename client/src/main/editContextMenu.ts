// The native right-click menu on what the page leaves to the platform: text
// fields, selected text, links and images. Electron draws none of its own.
// What it offers is `editMenuItems.ts`; this file shows it and carries out a choice.
//
// Chromium raises `context-menu` only when the page's `contextmenu` event was
// not cancelled, so a right-click the page answers itself (a `ContextMenu` in
// the renderer calls preventDefault, as the terminal's does) never reaches here.
// The Browser's <webview> pages are their own webContents and are not attached.
import { clipboard, Menu, shell, type BrowserWindow, type MenuItemConstructorOptions, type WebContents } from "electron";

import { editMenuItems, type EditAction, type EditItem } from "./editMenuItems.ts";

function run(contents: WebContents, action: EditAction): void {
  switch (action.kind) {
    case "lookUp":
      contents.showDefinitionForSelection();
      return;
    case "search":
      void shell.openExternal(`https://www.google.com/search?q=${encodeURIComponent(action.text)}`);
      return;
    case "replaceMisspelling":
      contents.replaceMisspelling(action.word);
      return;
    case "addToDictionary":
      contents.session.addWordToSpellCheckerDictionary(action.word);
      return;
    case "copyLink":
      clipboard.writeText(action.url);
      return;
    case "openLink":
      void shell.openExternal(action.url);
      return;
    case "copyImage":
      contents.copyImageAt(action.x, action.y);
      return;
    case "saveImage":
      // With no save path set, Electron asks where to save it.
      contents.downloadURL(action.url);
      return;
  }
}

function template(contents: WebContents, items: EditItem[]): MenuItemConstructorOptions[] {
  return items.map((item): MenuItemConstructorOptions => {
    if ("separator" in item) return { type: "separator" };
    if ("role" in item) return { role: item.role, enabled: item.enabled };
    if ("action" in item) {
      const action = item.action;
      return { label: item.label, click: () => run(contents, action) };
    }
    return { label: item.label, enabled: false };
  });
}

/** Shows the edit menu on [window]'s right-clicks that the page did not answer itself. */
export function attachEditContextMenu(window: BrowserWindow): void {
  const contents = window.webContents;
  contents.on("context-menu", (_, params) => {
    const items = editMenuItems(params, process.platform === "darwin");
    if (!items.length || window.isDestroyed()) return;
    Menu.buildFromTemplate(template(contents, items)).popup({ window, frame: params.frame ?? undefined });
  });
}
