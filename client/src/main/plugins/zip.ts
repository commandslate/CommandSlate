// Reads a plugin's zip: stored and deflated entries from the central
// directory, nothing else. Every name is checked to stay inside the folder
// it unpacks to, and the whole is capped, so a crafted archive cannot write
// outside it or fill the disk.
import { inflateRawSync } from "node:zlib";

import { insidePath } from "../../shared/plugins.ts";

export const MAX_ENTRIES = 2000;
export const MAX_UNPACKED = 64 * 1024 * 1024;

export type ZipEntry = { name: string; data: Buffer };

const EOCD = 0x06054b50;
const CENTRAL = 0x02014b50;
const LOCAL = 0x04034b50;

/** The files in [zip], directories left out; throws with a reason for an archive it will not read. */
export function readZip(zip: Buffer): ZipEntry[] {
  let end = -1;
  for (let i = zip.length - 22; i >= Math.max(0, zip.length - 22 - 65535); i--) {
    if (zip.readUInt32LE(i) === EOCD) {
      end = i;
      break;
    }
  }
  if (end < 0) throw new Error("not a zip file");
  const count = zip.readUInt16LE(end + 10);
  let at = zip.readUInt32LE(end + 16);
  if (count > MAX_ENTRIES) throw new Error(`more than ${MAX_ENTRIES} files`);
  const out: ZipEntry[] = [];
  let total = 0;
  for (let n = 0; n < count; n++) {
    if (zip.readUInt32LE(at) !== CENTRAL) throw new Error("the zip's directory is damaged");
    const flags = zip.readUInt16LE(at + 8);
    const method = zip.readUInt16LE(at + 10);
    const compressed = zip.readUInt32LE(at + 20);
    const size = zip.readUInt32LE(at + 24);
    const nameLength = zip.readUInt16LE(at + 28);
    const extraLength = zip.readUInt16LE(at + 30);
    const commentLength = zip.readUInt16LE(at + 32);
    const local = zip.readUInt32LE(at + 42);
    const name = zip.subarray(at + 46, at + 46 + nameLength).toString("utf8");
    at += 46 + nameLength + extraLength + commentLength;
    if (flags & 1) throw new Error("encrypted zips are not supported");
    if (name.endsWith("/")) continue;
    // macOS's Finder adds these; they are not part of the plugin.
    if (name.startsWith("__MACOSX/") || name.split("/").pop() === ".DS_Store") continue;
    if (!insidePath(name)) throw new Error(`the zip holds a path outside its folder: ${name}`);
    total += size;
    if (total > MAX_UNPACKED) throw new Error("the zip unpacks to more than 64 MB");
    if (zip.readUInt32LE(local) !== LOCAL) throw new Error("the zip's files are damaged");
    const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
    const raw = zip.subarray(start, start + compressed);
    const data = method === 0 ? Buffer.from(raw) : method === 8 ? inflateRawSync(raw, { maxOutputLength: size }) : null;
    if (!data) throw new Error(`unsupported compression in ${name}`);
    if (data.length !== size) throw new Error(`${name} did not unpack to its stated size`);
    out.push({ name, data });
  }
  return out;
}

/**
 * [entries] with a single top folder taken off, so a zip of the folder and
 * a zip of its contents install alike.
 */
export function unwrapTopFolder(entries: ZipEntry[]): ZipEntry[] {
  const tops = new Set(entries.map((e) => e.name.split("/")[0]));
  if (tops.size !== 1 || entries.some((e) => !e.name.includes("/"))) return entries;
  return entries.map((e) => ({ ...e, name: e.name.slice(e.name.indexOf("/") + 1) }));
}
