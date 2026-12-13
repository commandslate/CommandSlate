// The tray icon: whether the engine is up and on this build, how many agents
// it runs, and the way to update the engine, stop every agent, or get back
// to a window. macOS shows it in the menu bar as a template image the bar
// tints; Windows in its tray; Linux over StatusNotifierItem, so it needs a
// tray host on the bar (KDE, a waybar/DMS tray, GNOME's AppIndicator
// extension), which [trayHostPresent] says is there. Only Windows and Linux
// close the window into it: macOS keeps the app and its Dock icon anyway.
import { execFile } from "node:child_process";

import { app, dialog, Menu, nativeImage, Tray } from "electron";

import type { EngineStatus, EngineUpdate } from "../shared/bridge.ts";
import { l10n } from "../renderer/l10n.ts";

/** How often the agent count is reread: the engine pushes no event when a session ends. */
const POLL_MS = 5_000;

type TrayOptions = {
  icon: string;
  status: () => EngineStatus;
  /** Running agents in the engine (not its terminals or runs); null when it cannot be asked. */
  runningAgents: () => Promise<number | null>;
  show: () => void;
  /** The UI in the default browser, beside the app's windows. */
  openInBrowser: () => void;
  /** Ends every agent's turn; terminals and runs keep running. */
  stopAgents: () => Promise<void>;
  appVersion: string;
  /** The engine's version where it is behind [appVersion] and the app replaces it; null otherwise. */
  engineBehind: () => string | null;
  /** The engine update under way, with what it waits on; null when none. */
  engineUpdate: () => EngineUpdate | null;
  updateEngine: () => Promise<void>;
};

export type AppTray = {
  /** Rereads the count and redraws the menu, as after an engine state change. */
  refresh: () => void;
};

/**
 * Whether something will draw the icon. macOS and Windows always do; Linux
 * only when a StatusNotifierWatcher owns its bus name, which is asked each
 * time since a bar can start after the app.
 */
export function trayHostPresent(): Promise<boolean> {
  if (process.platform !== "linux") return Promise.resolve(true);
  return new Promise((done) => {
    execFile(
      "dbus-send",
      ["--session", "--print-reply", "--dest=org.freedesktop.DBus", "/org/freedesktop/DBus", "org.freedesktop.DBus.NameHasOwner", "string:org.kde.StatusNotifierWatcher"],
      { timeout: 2_000 },
      (error, stdout) => done(!error && /boolean true/.test(stdout)),
    );
  });
}

export function startTray(options: TrayOptions): AppTray | null {
  const t = l10n.tray;
  const mac = process.platform === "darwin";
  const image = nativeImage.createFromPath(options.icon);
  if (image.isEmpty()) return null;
  // macOS takes the template at its size (and its @2x beside it), tinted for the bar; Windows draws a 16px icon from a large one badly; a Linux host scales its own.
  if (mac) image.setTemplateImage(true);
  const tray = new Tray(mac ? image : image.resize({ width: process.platform === "win32" ? 32 : 64, quality: "best" }));
  let running: number | null = null;
  let drawn = "";

  const engineLine = (status: EngineStatus) =>
    status.state === "ready" ? t.engineRunning(status.engineVersion) : status.state === "starting" ? t.engineStarting : t.engineDown;

  const confirmStop = async (count: number) => {
    const { response } = await dialog.showMessageBox({
      type: "warning",
      message: t.stopTitle(count),
      detail: t.stopDetail,
      buttons: [t.stopConfirm, t.stopCancel],
      defaultId: 1,
      cancelId: 1,
    });
    if (response !== 0) return;
    await options.stopAgents();
    refresh();
  };

  const runUpdate = async () => {
    await options.updateEngine();
    refresh();
  };

  const draw = () => {
    const status = options.status();
    const up = status.state === "ready";
    const count = up ? running : null;
    const behind = up ? options.engineBehind() : null;
    const update = up ? options.engineUpdate() : null;
    // An update in place that waits says on what, and its item finishes it now.
    const waiting = update?.inPlace && update.waitingOn ? update.waitingOn : null;
    const lines = [engineLine(status), ...(count === null ? [] : [t.agents(count)]), ...(waiting ? [t.updateWaiting(waiting)] : [])];
    const key = [...lines, behind ?? "", status.engineVersion ?? ""].join("\n");
    // A menu rebuilt while it is open closes on some Linux hosts, so only a change redraws it.
    if (key === drawn) return;
    drawn = key;
    tray.setToolTip(`CommandSlate\n${lines.join("\n")}`);
    tray.setContextMenu(
      Menu.buildFromTemplate([
        ...lines.map((label) => ({ label, enabled: false })),
        { type: "separator" },
        { label: t.show, click: options.show },
        { label: t.openInBrowser, click: options.openInBrowser },
        { type: "separator" },
        // Behind, it updates; on this build it says so; otherwise (down, or a dev run's engine the app leaves be) the item stays, greyed.
        behind
          ? { label: waiting ? t.updateEngineNow(options.appVersion) : t.updateEngine(options.appVersion), click: () => void runUpdate() }
          : { label: up && status.engineVersion === options.appVersion ? t.engineCurrent : t.updateEngine(options.appVersion), enabled: false },
        { label: t.stopAgents, enabled: !!count, click: () => void confirmStop(count ?? 0) },
        { type: "separator" },
        { label: t.quit, click: () => app.quit() },
      ]),
    );
  };

  let reading = false;
  const refresh = () => {
    draw();
    if (reading) return;
    reading = true;
    void options
      .runningAgents()
      .then((count) => (running = count))
      .catch(() => (running = null))
      .finally(() => {
        reading = false;
        draw();
      });
  };

  // On macOS a click opens the menu, as every menu bar item's does.
  if (!mac) tray.on("click", options.show);
  refresh();
  const timer = setInterval(refresh, POLL_MS);
  app.once("will-quit", () => {
    clearInterval(timer);
    tray.destroy();
  });
  return { refresh };
}
