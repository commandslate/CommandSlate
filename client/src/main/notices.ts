// The system side of agent notices: what the workspace window posts to the
// OS, the Dock badge and bounce, and which notification a click came from.
// The window decides what is said and when (renderer/notices/); this only
// shows it, replaces one posted under the same id, and withdraws it.
import { app, BrowserWindow, Notification } from "electron";

import { CHANNEL, type BridgeEvent, type SystemNotice } from "../shared/bridge.ts";
import { handle, on } from "./handlers.ts";

/** The notifications still in the OS list, by the id they were posted under. */
const shown = new Map<string, { note: Notification; timer?: NodeJS.Timeout }>();

function withdraw(id: string): void {
  const held = shown.get(id);
  if (!held) return;
  shown.delete(id);
  clearTimeout(held.timer);
  held.note.close();
}

/** Wires the notice channels; [workspaceWindow] is where a click and a focus change are told. */
export function serveNotices(workspaceWindow: () => BrowserWindow | null): void {
  const tell = (event: BridgeEvent) => {
    const window = workspaceWindow();
    if (window && !window.isDestroyed()) window.webContents.send(CHANNEL.event, event);
  };

  handle(CHANNEL.postNotice, (_, notice: SystemNotice): Promise<boolean> => {
    if (!Notification.isSupported()) return Promise.resolve(false);
    withdraw(notice.id);
    // groupId is macOS's threadIdentifier and Windows' toast Group; Linux has no stacking.
    const note = new Notification({ title: notice.title, body: notice.body, silent: !notice.sound, ...(notice.group ? { groupId: notice.group } : {}) });
    const held: { note: Notification; timer?: NodeJS.Timeout } = { note };
    shown.set(notice.id, held);
    note.on("click", () => {
      withdraw(notice.id);
      const window = workspaceWindow();
      if (window && !window.isDestroyed()) {
        if (window.isMinimized()) window.restore();
        window.show();
        window.focus();
      }
      if (notice.target) tell({ type: "noticeClicked", target: notice.target });
    });
    note.on("close", () => {
      if (shown.get(notice.id)?.note === note) shown.delete(notice.id);
    });
    if (notice.clearAfterMs > 0) held.timer = setTimeout(() => withdraw(notice.id), notice.clearAfterMs);
    return new Promise((done) => {
      note.once("show", () => done(true));
      note.once("failed", () => (withdraw(notice.id), done(false)));
      note.show();
      // Linux and Windows may never say it showed; posting without an error is as much as they tell.
      // macOS answers either way once Notification Center has it, so silence there is a refusal.
      if (process.platform === "darwin") setTimeout(() => done(false), 10_000);
      else setTimeout(() => done(true), 2000);
    });
  });

  on(CHANNEL.clearNotices, (_, ids?: string[]) => {
    for (const id of ids ?? [...shown.keys()]) withdraw(id);
  });

  // macOS only: Settings offers the switch only there,
  // so a Linux launcher count could never be turned off.
  on(CHANNEL.setBadge, (_, count: number) => {
    if (process.platform === "darwin") app.setBadgeCount(Math.max(0, Math.floor(count)));
  });

  // macOS only: Settings offers the switch only there, so nothing elsewhere
  // could turn a taskbar flash off.
  on(CHANNEL.requestAttention, () => {
    if (process.platform === "darwin") app.dock?.bounce("informational");
  });

  handle(CHANNEL.appFocused, () => BrowserWindow.getFocusedWindow() !== null);

  // Focus moving between the app's own windows is not the operator leaving,
  // so a blur is only told once no window of ours has the keyboard.
  app.on("browser-window-focus", () => tell({ type: "appFocus", focused: true }));
  app.on("browser-window-blur", () => {
    setTimeout(() => {
      if (BrowserWindow.getFocusedWindow() === null) tell({ type: "appFocus", focused: false });
    }, 50);
  });
}
