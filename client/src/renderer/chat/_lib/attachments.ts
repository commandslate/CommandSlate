// Files on a turn. The engine writes them into the turn's text as the app
// does, on a trailing `Attached file(s): <path>, <path>` line, and that text
// is what the transcript keeps, so a sent turn is read back out of it here.
import { leaf } from "../../lib/paths.ts";

const MARKER = "Attached file(s): ";
const JOINER = " — ";
// The engine's projected chat cuts an absolute path to `…/<leaf>`, so a sent turn's paths arrive in that form.
const ABSOLUTE = /^([A-Za-z]:[\\/]|\\\\|\/|…[\\/])/;
const IMAGES = new Set(["png", "jpg", "jpeg", "gif", "webp", "bmp"]);

export type Turn = { text: string; files: string[] };

/** A turn's words and its files. Text with no attachment line of absolute paths is all words. */
export function parseTurn(raw: string): Turn {
  const words = { text: raw, files: [] };
  const at = raw.lastIndexOf(MARKER);
  if (at < 0) return words;
  const tail = raw.slice(at + MARKER.length);
  if (!tail.trim()) return words;
  const files: string[] = [];
  // A path may hold ", " itself: a piece that starts no path belongs to the one before.
  for (const piece of tail.split(", ")) {
    if (ABSOLUTE.test(piece)) files.push(piece);
    else if (files.length > 0) files[files.length - 1] += `, ${piece}`;
    else return words;
  }
  if (files.some((file) => !file.trim())) return words;
  const head = raw.slice(0, at);
  return { text: (head.endsWith(JOINER) ? head.slice(0, -JOINER.length) : head).trim(), files };
}

/** Whether the name claims a picture format. */
export function isImage(path: string): boolean {
  const name = leaf(path);
  const dot = name.lastIndexOf(".");
  return dot >= 0 && IMAGES.has(name.slice(dot + 1).toLowerCase());
}

/** The picture format a pasted item's MIME type names, as a file extension. */
export function extensionOf(mime: string): string {
  const kind = mime.split("/")[1] ?? "png";
  return kind === "jpeg" ? "jpg" : kind;
}
