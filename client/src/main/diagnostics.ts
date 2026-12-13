// The file half of Settings > Diagnostics: `<data>/diagnostics/diagnostics.log`,
// rotated past 512 KB to `.1`..`.3`.
// The window redacts every entry before it is sent here.
import { existsSync, mkdirSync, appendFileSync, renameSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";

import { shell, type BrowserWindow } from "electron";

import { CHANNEL } from "../shared/bridge.ts";
import { handle, on } from "./handlers.ts";

/** A move this long after the last one is a new drag. */
const DRAG_SETTLE_MS = 500;

/** This session's window drags, every window's. */
let dragsStarted = 0;

/**
 * Counts [window]'s moves by the operator into the Diagnostics line. The OS
 * runs the move (a CSS drag region on macOS, the native title bar elsewhere),
 * so the page never starts one and none is ever refused. `will-move` skips
 * the app's own moves; Linux has only `move`.
 */
export function countWindowDrags(window: BrowserWindow): void {
  let last = 0;
  const moved = () => {
    const now = Date.now();
    if (now - last > DRAG_SETTLE_MS) dragsStarted++;
    last = now;
  };
  if (process.platform === "linux") window.on("move", moved);
  else window.on("will-move", moved);
}

const MAX_FILE_BYTES = 512 * 1024;
const KEEP_FILES = 3;

/** `diagnostics.log` to `.1`, `.1` to `.2`, dropping past [keep]. */
function rotate(dir: string, keep: number): void {
  const nth = (i: number) => join(dir, `diagnostics.${i}.log`);
  rmSync(nth(keep), { force: true });
  for (let i = keep - 1; i >= 1; i--) if (existsSync(nth(i))) renameSync(nth(i), nth(i + 1));
  renameSync(join(dir, "diagnostics.log"), nth(1));
}

export function serveDiagnostics(dataDir: string): void {
  const dir = join(dataDir, "diagnostics");
  const path = join(dir, "diagnostics.log");
  // Made at start, so Reveal opens the folder
  // before the first entry; a folder that cannot be made leaves no log to reveal.
  let attached = true;
  try {
    mkdirSync(dir, { recursive: true });
  } catch {
    attached = false;
  }
  on(CHANNEL.appendDiagnostic, (_, text: string) => {
    try {
      mkdirSync(dir, { recursive: true });
      if (existsSync(path) && statSync(path).size > MAX_FILE_BYTES) rotate(dir, KEEP_FILES);
      appendFileSync(path, `${text}\n\n`);
    } catch {
      // A full disk or a locked file loses the file copy only; the entry is on the page.
    }
  });
  handle(CHANNEL.windowDrags, () => dragsStarted);
  handle(CHANNEL.revealDiagnosticsLog, () => {
    if (!attached) return false;
    if (existsSync(path)) {
      shell.showItemInFolder(path);
      return true;
    }
    if (!existsSync(dir)) return false;
    void shell.openPath(dir);
    return true;
  });
}
