// A file an agent showed in its chat (`show_in_chat`), for a phone's card. A
// phone never names a path: it names a message it was sent, and the feed
// holds where that message's file is. Only a file inside a chat's own
// `shown/` folder under `<data>/workspaces` is read, only of a kind listed
// here, and only up to a size a phone can hold.
import { readFile, realpath, stat } from "node:fs/promises";
import { dirname, extname, isAbsolute, join, relative, resolve, sep } from "node:path";

import { isShownPath } from "../../shared/fileMode.ts";
import type { PhoneShown, PhoneShownKind } from "../../shared/phone.ts";

/** The most of one file a phone is sent. */
export const MAX_SHOWN = 4 * 1024 * 1024;

const KINDS: Record<string, { kind: PhoneShownKind; mime: string }> = {
  ".png": { kind: "image", mime: "image/png" },
  ".jpg": { kind: "image", mime: "image/jpeg" },
  ".jpeg": { kind: "image", mime: "image/jpeg" },
  ".gif": { kind: "image", mime: "image/gif" },
  ".webp": { kind: "image", mime: "image/webp" },
  ".svg": { kind: "page", mime: "image/svg+xml" },
  ".html": { kind: "page", mime: "text/html" },
  ".htm": { kind: "page", mime: "text/html" },
  ".md": { kind: "text", mime: "text/markdown" },
  ".markdown": { kind: "text", mime: "text/markdown" },
  ".mmd": { kind: "text", mime: "text/plain" },
  ".txt": { kind: "text", mime: "text/plain" },
  ".json": { kind: "text", mime: "application/json" },
  ".csv": { kind: "text", mime: "text/csv" },
};

/** What kind of card [path] gets on a phone, or undefined for a file a phone is not sent. */
export const shownKind = (path: string): PhoneShownKind | undefined => KINDS[extname(path).toLowerCase()]?.kind;

/** A shown file read on a paired computer, whose engine holds [path] to its own chats' folders: as `readShown`, from its [base64]. */
export function shownFrom(base64: string, path: string, title: string): PhoneShown | null {
  const known = KINDS[extname(path).toLowerCase()];
  return known && base64.length <= Math.ceil(MAX_SHOWN / 3) * 4 ? { title, kind: known.kind, mime: known.mime, data: base64 } : null;
}

/** The file at [path] for a phone, or null when it is not one a chat showed, not a kind a phone draws, or too large. */
export async function readShown(workspacesDir: string, path: string, title: string): Promise<PhoneShown | null> {
  const known = KINDS[extname(path).toLowerCase()];
  if (!known || !isAbsolute(path)) return null;
  try {
    // Links are resolved first, so one that points out of the folder is refused.
    const real = await realpath(resolve(path));
    // A data folder an older build made keeps its workspaces under `boards`, as the engine still reads them.
    const homes = [workspacesDir, join(dirname(workspacesDir), "boards")];
    const rels = await Promise.all(homes.map((home) => realpath(home).then((at) => relative(at, real), () => "")));
    const rel = rels.find((one) => one && !one.startsWith("..") && !isAbsolute(one));
    if (!rel || !isShownPath(rel.split(sep))) return null;
    const about = await stat(real);
    if (!about.isFile() || about.size > MAX_SHOWN) return null;
    const bytes = await readFile(real);
    return { title, kind: known.kind, mime: known.mime, data: bytes.toString("base64") };
  } catch {
    return null;
  }
}
