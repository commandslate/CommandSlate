// What the native right-click menu on a Browser page (`webviewContextMenu.ts`)
// offers: the edit menu's rows for text, links and images, with a link also
// opened in the page itself, then the page's own Back, Forward and Reload,
// its address, and Inspect Element. Kept apart from Electron's runtime so it
// can be tested.
import { l10n } from "../renderer/l10n.ts";
import { editMenuItems, type EditAction, type EditItem, type EditParams } from "./editMenuItems.ts";

/** A choice only a Browser page has. */
export type PageAction =
  | { kind: "back" }
  | { kind: "forward" }
  | { kind: "reload" }
  | { kind: "openLinkHere"; url: string }
  | { kind: "copyPageAddress"; url: string }
  | { kind: "inspect"; x: number; y: number };

export type PageItem = Exclude<EditItem, { action: EditAction }> | { label: string; action: EditAction | PageAction; enabled?: boolean };

/** Where the page stands, as its webContents says. */
export type PageState = { canGoBack: boolean; canGoForward: boolean; pageURL: string };

const RULE: PageItem = { separator: true };
const web = (url: string) => /^https?:/i.test(url);

/** The menu for a right-click on a Browser page; never empty, since the page's own rows are always there. */
export function webviewMenuItems(params: EditParams, page: PageState, mac: boolean): PageItem[] {
  const text = l10n.pageMenu;
  const edit: PageItem[] = editMenuItems(params, mac);
  // The edit menu opens a web link in the operator's browser; here it can also open where it was clicked.
  const link = edit.findIndex((item) => "action" in item && item.action.kind === "openLink");
  if (link >= 0) edit.splice(link, 0, { label: text.openLinkHere, action: { kind: "openLinkHere", url: params.linkURL } });
  const nav: PageItem[] = [
    { label: text.back, action: { kind: "back" }, enabled: page.canGoBack },
    { label: text.forward, action: { kind: "forward" }, enabled: page.canGoForward },
    { label: text.reload, action: { kind: "reload" } },
  ];
  const tail: PageItem[] = [
    ...(web(page.pageURL) ? [{ label: text.copyPageAddress, action: { kind: "copyPageAddress", url: page.pageURL } } as PageItem] : []),
    { label: text.inspect, action: { kind: "inspect", x: params.x, y: params.y } },
  ];
  // Text, a link or an image lead, as their own menu would; the page's rows follow.
  return edit.length ? [...edit, RULE, ...nav, RULE, ...tail] : [...nav, RULE, ...tail];
}
