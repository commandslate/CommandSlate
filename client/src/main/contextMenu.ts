// Right-click menus as the OS's own (`Bridge.showContextMenu`): the page
// sends its rows as plain data (`ui/Menu.tsx` maps its ContextMenu's
// children), this pops them up as a native menu where the pointer was and
// answers the chosen row's id, or null when the menu was dismissed. The rows
// are checked in `contextMenuItems.ts`.
import { Menu, nativeImage, type MenuItemConstructorOptions, type NativeImage } from "electron";

import { CHANNEL, type NativeMenuItem } from "../shared/bridge.ts";
import { checkItems } from "./contextMenuItems.ts";
import { handle, windowOf } from "./handlers.ts";

/**
 * How long a dismissal waits before answering null. On macOS the menu's
 * close callback can run before the chosen row's click is delivered, so the
 * click gets this long to answer first.
 */
const CLICK_GRACE_MS = 100;

/** Each row icon made so far, by its data URL, so a menu opened again does not decode them again. */
const images = new Map<string, NativeImage | null>();
/** How many icons [images] keeps; past that it starts over. */
const MAX_IMAGES = 256;

/**
 * A row's icon (a 32px PNG data URL, checked) as a 16pt image with the PNG as
 * its @2x representation, marked a template so macOS tints it for light,
 * dark and the highlighted row. Null when it does not decode.
 */
function iconImage(url: string): NativeImage | null {
  const known = images.get(url);
  if (known !== undefined) return known;
  if (images.size >= MAX_IMAGES) images.clear();
  const buffer = Buffer.from(url.slice(url.indexOf(",") + 1), "base64");
  let image: NativeImage | null = nativeImage.createFromBuffer(buffer, { scaleFactor: 2 });
  if (image.isEmpty()) image = null;
  else image.setTemplateImage(true);
  images.set(url, image);
  return image;
}

/** [items] as Electron's menu template; [choose] is called with a row's id when it is clicked. */
function template(items: readonly NativeMenuItem[], choose: (id: string) => void): MenuItemConstructorOptions[] {
  return items.map((item): MenuItemConstructorOptions => {
    if (item.type === "separator") return { type: "separator" };
    const icon = item.icon ? iconImage(item.icon) : null;
    const common = { label: item.label, sublabel: item.sublabel, enabled: item.enabled, ...(icon ? { icon } : {}) };
    if (item.submenu) return { ...common, submenu: template(item.submenu, choose) };
    return {
      ...common,
      ...(item.checked !== undefined ? { type: "checkbox", checked: item.checked } : {}),
      // Shown at the row's end and pressed while the menu is open; a context menu registers nothing app-wide.
      ...(item.accelerator ? { accelerator: item.accelerator } : {}),
      click: () => choose(item.id),
    };
  });
}

export function serveContextMenu(): void {
  handle(CHANNEL.showContextMenu, (caller, rawItems: unknown, x: unknown, y: unknown): Promise<string | null> | null => {
    // A browser tab has no window for the menu to open over; it draws the page's own.
    const window = windowOf(caller);
    if (!window || caller.kind !== "window") return null;
    const items = checkItems(rawItems);
    if (!items || items.length === 0 || typeof x !== "number" || typeof y !== "number" || !Number.isFinite(x) || !Number.isFinite(y)) return null;
    // The page measures in its own pixels; the popup wants the window's, which differ when zoomed (as `serveMenuButton`).
    const zoom = caller.sender.getZoomFactor();
    return new Promise((resolve) => {
      let settled = false;
      const answer = (id: string | null) => {
        if (settled) return;
        settled = true;
        resolve(id);
      };
      const menu = Menu.buildFromTemplate(template(items, answer));
      menu.popup({ window, x: Math.round(x * zoom), y: Math.round(y * zoom), callback: () => setTimeout(() => answer(null), CLICK_GRACE_MS) });
    });
  });
}
