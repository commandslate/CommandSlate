// The Electron a dev run starts. On macOS the Dock and the menu bar take the
// app's name and icon from its bundle, which for `electron .` is Electron's
// own; so a dev run starts a copy of Electron.app named CommandSlate, with
// the app's icon, kept under .dev/ and remade whenever Electron changes.
// Windows and Linux take both from the window, which main.ts sets.
import { execFileSync } from "node:child_process";
import { constants, cpSync, existsSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

import electron from "electron";

const here = dirname(new URL(import.meta.url).pathname);

/**
 * The switches a dev run starts Electron with. Where the kernel keeps user
 * namespaces from unprivileged apps (Ubuntu 23.10+ through AppArmor, older
 * Debian through a sysctl), Chromium's sandbox needs chrome-sandbox owned by
 * root and setuid, which an npm install never makes it; without either
 * Electron aborts at launch, so a dev run goes unsandboxed and says so.
 */
export function devElectronArgs() {
  if (process.platform !== "linux") return [];
  const helper = statSync(join(dirname(electron), "chrome-sandbox"), { throwIfNoEntry: false });
  if (helper && helper.uid === 0 && helper.mode & constants.S_ISUID) return [];
  const sysctl = (name) => {
    try {
      return readFileSync(`/proc/sys/kernel/${name}`, "utf8").trim();
    } catch {
      return undefined;
    }
  };
  if (sysctl("apparmor_restrict_unprivileged_userns") !== "1" && sysctl("unprivileged_userns_clone") !== "0") return [];
  console.warn(
    "[dev] This kernel keeps user namespaces from unprivileged apps and chrome-sandbox is not root-owned setuid, " +
      "so Electron runs with --no-sandbox. To keep the sandbox: sudo chown root " +
      `${join(dirname(electron), "chrome-sandbox")} && sudo chmod 4755 ${join(dirname(electron), "chrome-sandbox")}`,
  );
  return ["--no-sandbox"];
}

export function devElectron() {
  if (process.platform !== "darwin") return electron;
  const source = resolve(electron, "../../..");
  const app = join(here, ".dev", "CommandSlate.app");
  const binary = join(app, "Contents", "MacOS", "Electron");
  const stamp = join(here, ".dev", "electron-version");
  const version = readFileSync(join(source, "Contents", "Info.plist"), "utf8");
  if (existsSync(binary) && existsSync(stamp) && readFileSync(stamp, "utf8") === version) return binary;
  rmSync(app, { recursive: true, force: true });
  // A clone on APFS: no second copy of Electron on disk.
  cpSync(source, app, { recursive: true, verbatimSymlinks: true, mode: constants.COPYFILE_FICLONE });
  const plist = join(app, "Contents", "Info.plist");
  for (const [key, value] of [
    ["CFBundleName", "CommandSlate"],
    ["CFBundleDisplayName", "CommandSlate"],
    ["CFBundleIdentifier", "ai.commandslate.desktop.dev"],
  ]) {
    execFileSync("plutil", ["-replace", key, "-string", value, plist]);
  }
  cpSync(join(here, "build", "icon.icns"), join(app, "Contents", "Resources", "electron.icns"));
  // The edits break Electron's seal; an ad-hoc signature makes the bundle whole again.
  execFileSync("codesign", ["--force", "--deep", "--sign", "-", app], { stdio: "ignore" });
  writeFileSync(stamp, version);
  return binary;
}
