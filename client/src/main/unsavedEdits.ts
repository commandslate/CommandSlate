// Edits the Explorer holds and has not saved, by the window that holds them:
// closing that window, or the app, asks before it drops them.
import { BrowserWindow, dialog, type WebContents } from "electron";

import { CHANNEL } from "../shared/bridge.ts";
import { l10n } from "../renderer/l10n.ts";
import { on } from "./handlers.ts";

const held = new Map<WebContents, string[]>();
const watched = new WeakSet<WebContents>();
/** How many files a question names. */
const NAMED = 5;

export function serveUnsavedEdits(): void {
  on(CHANNEL.unsavedEdits, (caller, names: unknown) => {
    if (caller.kind !== "window") return;
    const { sender } = caller;
    const files = Array.isArray(names) ? names.filter((name): name is string => typeof name === "string") : [];
    if (files.length === 0) return void held.delete(sender);
    held.set(sender, files);
    if (watched.has(sender)) return;
    watched.add(sender);
    sender.once("destroyed", () => held.delete(sender));
    // A reloaded page starts with none.
    sender.on("did-navigate", () => held.delete(sender));
  });
}

export const holdsEdits = (window?: BrowserWindow): boolean => (window ? held.has(window.webContents) : held.size > 0);

/** The question on screen; a second close or quit waits for its answer. */
let asking: Promise<boolean> | null = null;

/** Whether nothing unsaved is lost by closing [window], or every window without one: asked when something would be. */
export function mayDropEdits(window?: BrowserWindow): Promise<boolean> {
  return (asking ??= ask(window).finally(() => (asking = null)));
}

async function ask(window?: BrowserWindow): Promise<boolean> {
  const files = window ? (held.get(window.webContents) ?? []) : [...held.values()].flat();
  if (files.length === 0) return true;
  const over = window ?? BrowserWindow.getAllWindows().find((each) => held.has(each.webContents));
  if (over && !over.isVisible()) over.show();
  const t = l10n.unsaved;
  const options: Electron.MessageBoxOptions = {
    type: "warning",
    message: t.title(files.length),
    detail: [...files.slice(0, NAMED), ...(files.length > NAMED ? [t.more(files.length - NAMED)] : [])].join("\n"),
    buttons: [t.keep, t.drop],
    defaultId: 0,
    cancelId: 0,
  };
  const { response } = over ? await dialog.showMessageBox(over, options) : await dialog.showMessageBox(options);
  if (response !== 1) return false;
  if (window) held.delete(window.webContents);
  else held.clear();
  return true;
}
