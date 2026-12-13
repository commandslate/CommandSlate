// The Explorer's markdown and SVG source, read and saved as the file is on
// disk. Only an existing file of
// those kinds, at most 1.5 MB of UTF-8, is ever read or written here.
import { readFile, stat, writeFile } from "node:fs/promises";
import { basename, extname } from "node:path";

import { CHANNEL } from "../shared/bridge.ts";
import { handle } from "./handlers.ts";

const MAX_BYTES = 1536 * 1024;
const EDITABLE = new Set([".md", ".markdown", ".svg"]);

async function editable(path: string): Promise<boolean> {
  if (!EDITABLE.has(extname(path).toLowerCase())) return false;
  try {
    const info = await stat(path);
    return info.isFile() && info.size <= MAX_BYTES;
  } catch {
    return false;
  }
}

export function serveEditableFiles(): void {
  /** The file's text, or null when it is not one this edits or is not UTF-8. */
  handle(CHANNEL.readEditable, async (_, path: string): Promise<string | null> => {
    if (!(await editable(path))) return null;
    try {
      return new TextDecoder("utf-8", { fatal: true }).decode(await readFile(path));
    } catch {
      return null;
    }
  });
  /** Whether it was written; when not, the file's name and the OS's words where it gave some. */
  handle(CHANNEL.saveEditable, async (_, path: string, text: string): Promise<{ ok: true } | { ok: false; name: string; os?: string }> => {
    if (!(await editable(path))) return { ok: false, name: basename(path) };
    try {
      await writeFile(path, text, "utf8");
      return { ok: true };
    } catch (e) {
      return { ok: false, name: basename(path), os: e instanceof Error ? e.message : undefined };
    }
  });
}
