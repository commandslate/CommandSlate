// The desktop apps a checkout or a file opens in: VS Code or a JetBrains
// IDE, whichever are installed, the file manager and a terminal.
//
// Where one is differs by platform:
// - macOS: the app bundle, in an Applications folder or found by bundle id
//   through Spotlight; opened with `open -a`, so no shell command has to be
//   installed.
// - Windows and Linux: the editor's launcher on PATH (VS Code adds `code`;
//   JetBrains Toolbox adds `rider`, `webstorm` and the rest).
// The file manager and terminal are the platform's own.
import { execFile, spawn } from "node:child_process";
import { existsSync, lstatSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, delimiter, isAbsolute, join, win32 } from "node:path";

import { app, nativeImage, shell } from "electron";

import type { OpenInApp } from "../shared/bridge.ts";

type Kind = "editor" | "files" | "terminal";
type Known = { id: string; label: string; bundleId: string; macApp: string; launchers: string[]; kind: Kind };

const KNOWN: Known[] = [
  { id: "vscode", label: "VS Code", bundleId: "com.microsoft.VSCode", macApp: "Visual Studio Code", launchers: ["code"], kind: "editor" },
  { id: "rider", label: "Rider", bundleId: "com.jetbrains.rider", macApp: "Rider", launchers: ["rider", "rider.sh"], kind: "editor" },
  { id: "webstorm", label: "WebStorm", bundleId: "com.jetbrains.WebStorm", macApp: "WebStorm", launchers: ["webstorm", "webstorm.sh"], kind: "editor" },
  { id: "phpstorm", label: "PhpStorm", bundleId: "com.jetbrains.PhpStorm", macApp: "PhpStorm", launchers: ["phpstorm", "phpstorm.sh"], kind: "editor" },
  { id: "datagrip", label: "DataGrip", bundleId: "com.jetbrains.datagrip", macApp: "DataGrip", launchers: ["datagrip", "datagrip.sh"], kind: "editor" },
  { id: "files", label: "Finder", bundleId: "com.apple.finder", macApp: "Finder", launchers: ["xdg-open"], kind: "files" },
  {
    id: "terminal",
    label: "Terminal",
    bundleId: "com.apple.Terminal",
    macApp: "Terminal",
    launchers: ["x-terminal-emulator", "gnome-terminal", "konsole", "xfce4-terminal", "xterm"],
    kind: "terminal",
  },
];

/** An app found on this machine: what it is and what launches it. */
type Found = Known & { launch: string };

const run = (command: string, args: string[]): Promise<string> =>
  new Promise((done) => execFile(command, args, { timeout: 5000 }, (error, out) => done(error ? "" : out)));

/** Whether [file] is something to run. A PATH entry that cannot be read is passed over, never thrown. */
function isLauncher(file: string): boolean {
  try {
    return statSync(file, { throwIfNoEntry: false })?.isFile() ?? false;
  } catch {
    // A Windows Store app's alias (Windows Terminal's `wt.exe`) runs but
    // cannot be followed, so it is read as the link it is.
    try {
      const link = lstatSync(file, { throwIfNoEntry: false });
      return link !== undefined && !link.isDirectory();
    } catch {
      return false;
    }
  }
}

/** The first of [names] on PATH, with Windows's own extensions tried. */
function onPath(names: string[]): string | undefined {
  const dirs = (process.env.PATH ?? "").split(delimiter).filter(Boolean);
  const endings = process.platform === "win32" ? [".exe", ".cmd", ".bat", ""] : [""];
  for (const name of names) {
    for (const dir of dirs) {
      for (const ending of endings) {
        const file = join(dir, name + ending);
        if (isLauncher(file)) return file;
      }
    }
  }
  return undefined;
}

async function macApp(known: Known): Promise<string | undefined> {
  const places = ["/Applications", join(homedir(), "Applications"), "/System/Applications", "/System/Applications/Utilities", "/System/Library/CoreServices"];
  for (const place of places) {
    const bundle = join(place, `${known.macApp}.app`);
    if (existsSync(bundle)) return bundle;
  }
  // JetBrains Toolbox and a renamed bundle live elsewhere.
  const hits = await run("mdfind", [`kMDItemCFBundleIdentifier == "${known.bundleId}"`]);
  return hits.split("\n").find((line) => line.endsWith(".app"));
}

async function find(known: Known): Promise<Found | undefined> {
  if (process.platform === "darwin") {
    const bundle = await macApp(known);
    return bundle ? { ...known, launch: bundle } : undefined;
  }
  if (process.platform === "win32" && known.kind !== "editor") {
    const launch = known.kind === "files" ? onPath(["explorer"]) : (onPath(["wt"]) ?? onPath(["cmd"]));
    if (!launch) return undefined;
    const label = known.kind === "files" ? "File Explorer" : basename(launch).toLowerCase() === "wt.exe" ? "Windows Terminal" : known.label;
    return { ...known, label, launch };
  }
  const launch = onPath(known.launchers);
  if (!launch) return undefined;
  return { ...known, label: known.kind === "files" ? "Files" : known.label, launch };
}

let found: Promise<Found[]> | undefined;

/** Looked up once per session; an app installed later shows after a restart. */
const installed = (): Promise<Found[]> => (found ??= Promise.all(KNOWN.map(find)).then((all) => all.filter((f): f is Found => f !== undefined)));

/** The app's own icon as a picture the window can draw; none when the OS gives none. */
async function iconOf(launch: string): Promise<string | undefined> {
  if (process.platform === "linux") return undefined;
  try {
    // macOS gives `getFileIcon` the generic document tile for an app bundle;
    // its QuickLook thumbnail is the app's real icon. 64px stays sharp at
    // the menu's 16px on a 2x or 3x screen.
    const icon =
      process.platform === "darwin"
        ? await nativeImage.createThumbnailFromPath(launch, { width: 64, height: 64 })
        : await app.getFileIcon(launch, { size: "small" });
    return icon.isEmpty() ? undefined : icon.toDataURL();
  } catch {
    return undefined;
  }
}

/** The apps this machine can open a checkout or a file in, editors first. */
export async function openInApps(): Promise<OpenInApp[]> {
  const apps = await installed();
  return Promise.all(apps.map(async (a) => ({ id: a.id, label: a.label, kind: a.kind, icon: await iconOf(a.launch) })));
}

const detached = (command: string, args: string[], cwd?: string): void => {
  // A Windows .cmd shim only runs through a shell.
  const shim = process.platform === "win32" && /\.(cmd|bat)$/i.test(command);
  spawn(command, args, { detached: true, stdio: "ignore", cwd, shell: shim }).unref();
};

/**
 * Opens [paths] in the app [id], or each in the OS's default app when it is
 * null. Only paths that exist are opened, and only by an app from the list
 * above, so nothing the window names is ever run. False when it did not start.
 */
export async function openIn(id: string | null, paths: string[]): Promise<boolean> {
  // A thread's record spells its folders in lower case; an editor keys its
  // windows and history by the path, so it gets the disk's own spelling.
  const real = paths.filter((p) => isAbsolute(p) && existsSync(p)).map((p) => realpathSync.native(p));
  if (real.length === 0) return false;
  try {
    if (id === null) {
      const errors = await Promise.all(real.map((p) => shell.openPath(p)));
      return errors.every((e) => e === "");
    }
    const target = (await installed()).find((a) => a.id === id);
    if (!target) return false;
    if (process.platform === "darwin") {
      // VS Code's own CLI puts several folders in one multi-root window;
      // `open -a` would give each its own.
      const cli = join(target.launch, "Contents", "Resources", "app", "bin", "code");
      if (target.id === "vscode" && real.length > 1 && existsSync(cli)) {
        detached(cli, real);
        return true;
      }
      // A bare `open` on a folder shows it in Finder.
      const args = target.kind === "files" ? real : ["-a", target.launch, ...real];
      return await new Promise<boolean>((done) => execFile("open", args, (error) => done(!error)));
    }
    if (target.kind === "editor") {
      detached(target.launch, real);
      return true;
    }
    // One window per folder: these take a folder, not a list.
    for (const path of real) {
      const dir = statSync(path).isDirectory() ? path : join(path, "..");
      if (target.kind === "files") detached(target.launch, [process.platform === "win32" ? win32.normalize(dir) : dir]);
      else if (basename(target.launch).toLowerCase() === "wt.exe") detached(target.launch, ["-d", win32.normalize(dir)]);
      else if (process.platform === "win32") detached("cmd.exe", ["/c", "start", "", "cmd.exe", "/K", "cd", "/d", win32.normalize(dir)]);
      // A Linux terminal opens in the directory it is started in.
      else detached(target.launch, [], dir);
    }
    return true;
  } catch {
    return false;
  }
}
