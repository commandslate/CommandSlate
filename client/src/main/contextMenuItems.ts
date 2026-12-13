// The rows a page sends for a native right-click menu (`contextMenu.ts`),
// checked before they become one. Kept apart from Electron's runtime so it
// can be tested.
import { MENU_ICON_MAX_LENGTH, type NativeMenuItem } from "../shared/bridge.ts";

/** How deep submenus may nest; anything deeper from a page is dropped. */
const MAX_DEPTH = 4;

/** A row icon as the page sends it: a base64 PNG data URL and nothing else. */
const PNG_DATA_URL = /^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/;

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;

/** [value] when it is an icon a row may show (`NativeMenuItem.icon`), else undefined. */
export function checkIcon(value: unknown): string | undefined {
  return typeof value === "string" && value.length <= MENU_ICON_MAX_LENGTH && PNG_DATA_URL.test(value) ? value : undefined;
}

/**
 * The rows a page sent, checked: they arrive from a page, so nothing is
 * trusted as typed. Null when they are not rows at all. An icon that is not a
 * small PNG data URL is dropped, its row kept.
 */
export function checkItems(value: unknown, depth = 0): NativeMenuItem[] | null {
  if (!Array.isArray(value) || depth > MAX_DEPTH) return null;
  const items: NativeMenuItem[] = [];
  for (const raw of value) {
    if (!isRecord(raw)) return null;
    if (raw.type === "separator") {
      items.push({ type: "separator" });
      continue;
    }
    if (raw.type !== "item" || typeof raw.id !== "string" || typeof raw.label !== "string") return null;
    const item: NativeMenuItem = { type: "item", id: raw.id, label: raw.label, enabled: raw.enabled !== false };
    if (typeof raw.sublabel === "string" && raw.sublabel) item.sublabel = raw.sublabel;
    if (typeof raw.checked === "boolean") item.checked = raw.checked;
    if (typeof raw.accelerator === "string" && /^[A-Z0-9]$/.test(raw.accelerator)) item.accelerator = raw.accelerator;
    const icon = checkIcon(raw.icon);
    if (icon) item.icon = icon;
    if (raw.submenu !== undefined) {
      const submenu = checkItems(raw.submenu, depth + 1);
      if (!submenu) return null;
      item.submenu = submenu;
    }
    items.push(item);
  }
  return items;
}
