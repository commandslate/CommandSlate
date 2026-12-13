// Opening the app when the operator signs in to the computer, which is what
// brings a shared computer's engine (and its LAN listener, Settings >
// Environments) back after a restart with nobody at it.
//
// macOS and Windows keep the switch themselves (`app.setLoginItemSettings`).
// Linux has no such call: the desktop's autostart folder takes a launcher
// file (`autostartEntry.ts`), which is the switch. Only a packaged app has
// anything to open.
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

import { app } from "electron";

import { autostartEntry, autostartFile } from "./autostartEntry.ts";

/** Whether this build can open at sign-in, and whether it is set to. */
export type LoginItem = { supported: boolean; on: boolean };

/** What the desktop starts: the AppImage itself (its mount point changes each run), else this executable. */
const executable = (): string => process.env.APPIMAGE || process.execPath;
/** The launcher's name, one per installed app so two channels keep a switch each. */
const launcherName = (): string => app.getName().toLowerCase().replace(/[^a-z0-9]+/g, "-");

export function loginItem(): LoginItem {
  if (!app.isPackaged) return { supported: false, on: false };
  if (process.platform === "linux") return { supported: true, on: existsSync(autostartFile(launcherName())) };
  return { supported: true, on: app.getLoginItemSettings().openAtLogin };
}

/** Sets the switch and answers what it now is. */
export function setLoginItem(on: boolean): LoginItem {
  if (!app.isPackaged) return { supported: false, on: false };
  if (process.platform === "linux") {
    const file = autostartFile(launcherName());
    if (on) {
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, autostartEntry(app.getName(), executable()));
    } else {
      rmSync(file, { force: true });
    }
  } else {
    app.setLoginItemSettings({ openAtLogin: on });
  }
  return loginItem();
}
