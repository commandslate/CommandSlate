// The native right-click menu on a Browser page. Each <webview> is its own
// webContents, which the window's edit menu (`editContextMenu.ts`) does not
// reach, and Electron draws no menu of its own; this one is attached to each
// as it is created. What it offers is `webviewMenuItems.ts`.
import { BrowserWindow, clipboard, Menu, shell, type MenuItemConstructorOptions, type WebContents } from "electron";

import type { EditAction } from "./editMenuItems.ts";
import { webviewMenuItems, type PageAction, type PageItem } from "./webviewMenuItems.ts";

function run(page: WebContents, action: EditAction | PageAction): void {
  switch (action.kind) {
    case "back":
      page.navigationHistory.goBack();
      return;
    case "forward":
      page.navigationHistory.goForward();
      return;
    case "reload":
      page.reload();
      return;
    case "openLinkHere":
      void page.loadURL(action.url);
      return;
    case "copyPageAddress":
    case "copyLink":
      clipboard.writeText(action.url);
      return;
    case "inspect":
      page.inspectElement(action.x, action.y);
      return;
    case "openLink":
      void shell.openExternal(action.url);
      return;
    case "lookUp":
      page.showDefinitionForSelection();
      return;
    case "search":
      void shell.openExternal(`https://www.google.com/search?q=${encodeURIComponent(action.text)}`);
      return;
    case "replaceMisspelling":
      page.replaceMisspelling(action.word);
      return;
    case "addToDictionary":
      page.session.addWordToSpellCheckerDictionary(action.word);
      return;
    case "copyImage":
      page.copyImageAt(action.x, action.y);
      return;
    case "saveImage":
      page.downloadURL(action.url);
      return;
  }
}

function template(page: WebContents, items: PageItem[]): MenuItemConstructorOptions[] {
  return items.map((item): MenuItemConstructorOptions => {
    if ("separator" in item) return { type: "separator" };
    if ("role" in item) return { role: item.role, enabled: item.enabled };
    if ("action" in item) {
      const action = item.action;
      return { label: item.label, enabled: item.enabled ?? true, click: () => run(page, action) };
    }
    return { label: item.label, enabled: false };
  });
}

/** Shows the page menu on [page]'s right-clicks that the page did not answer itself. */
export function attachWebviewContextMenu(page: WebContents): void {
  page.on("context-menu", (_, params) => {
    const host = page.hostWebContents;
    const window = host ? BrowserWindow.fromWebContents(host) : null;
    if (!window || window.isDestroyed()) return;
    const history = page.navigationHistory;
    const items = webviewMenuItems(params, { canGoBack: history.canGoBack(), canGoForward: history.canGoForward(), pageURL: page.getURL() }, process.platform === "darwin");
    // At the pointer, over the window that hosts the page.
    Menu.buildFromTemplate(template(page, items)).popup({ window });
  });
}
