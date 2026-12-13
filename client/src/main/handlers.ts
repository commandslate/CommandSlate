// The app's one handler registry (`registry.ts`), over ipcMain, and what a
// handler needs to act for whichever caller asked.
import { BrowserWindow, ipcMain } from "electron";

import { CHANNEL, type BridgeEvent } from "../shared/bridge.ts";
import { createRegistry, type Caller } from "./registry.ts";

export type { Caller, TabCaller, WindowCaller } from "./registry.ts";

export const registry = createRegistry(ipcMain);

/** Registers a channel the caller waits on, for app windows and browser tabs alike. */
export const handle = registry.handle;
/** Registers a fire-and-forget channel, for app windows and browser tabs alike. */
export const on = registry.on;

/** The asking app window; null for a browser tab, or a window already gone. */
export function windowOf(caller: Caller): BrowserWindow | null {
  if (caller.kind !== "window" || caller.sender.isDestroyed()) return null;
  const window = BrowserWindow.fromWebContents(caller.sender);
  return window && !window.isDestroyed() ? window : null;
}

/** Sends [event] to the caller only: its window, or its tab's socket. */
export function tell(caller: Caller, event: BridgeEvent): void {
  if (caller.kind === "tab") return caller.tell(event);
  if (!caller.sender.isDestroyed()) caller.sender.send(CHANNEL.event, event);
}
