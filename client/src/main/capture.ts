// The app capture: a window screenshot from the View menu,
// its shortcut or the palette, written as a PNG under the data folder's
// `captures` (the newest hundred kept, where the OS does not sweep them as
// it does a temp folder) and copied, so it can be pasted into a chat.
import { existsSync } from "node:fs";
import { mkdir, readdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { clipboard, ClipboardItem, type BrowserWindow } from "electron";

/** `capture-YYYYMMDD-HHMMSS.png`. */
function captureName(now = new Date()): string {
  const two = (n: number) => String(n).padStart(2, "0");
  return `capture-${now.getFullYear()}${two(now.getMonth() + 1)}${two(now.getDate())}-${two(now.getHours())}${two(now.getMinutes())}${two(now.getSeconds())}`;
}

/** How many captures are kept; the oldest go first. */
const KEEP_CAPTURES = 100;

/** Deletes all but the newest [keep] captures in [dir]; names sort by when they were taken. */
async function pruneCaptures(dir: string, keep = KEEP_CAPTURES): Promise<void> {
  const shots = (await readdir(dir)).filter((f) => /^capture-.*\.png$/.test(f)).sort();
  await Promise.all(shots.slice(0, Math.max(0, shots.length - keep)).map((f) => rm(join(dir, f), { force: true })));
}

/**
 * Pictures [window]'s page into `<dataDir>/captures`; the file is written
 * even when the clipboard refuses. False when nothing could be taken.
 */
export async function captureWindow(window: BrowserWindow, dataDir: string): Promise<boolean> {
  if (window.isDestroyed()) return false;
  const image = await window.webContents.capturePage();
  if (image.isEmpty()) return false;
  const dir = join(dataDir, "captures");
  await mkdir(dir, { recursive: true });
  const stem = captureName();
  let path = join(dir, `${stem}.png`);
  for (let n = 2; existsSync(path); n++) path = join(dir, `${stem}-${n}.png`);
  const png = image.toPNG();
  await writeFile(path, png);
  await pruneCaptures(dir).catch(() => undefined);
  try {
    await clipboard.write([new ClipboardItem({ "image/png": new Blob([new Uint8Array(png)], { type: "image/png" }) })]);
  } catch {
    // The file is written either way; the clipboard is a convenience.
  }
  return true;
}
