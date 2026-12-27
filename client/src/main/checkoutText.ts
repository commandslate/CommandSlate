// A checkout's text files, read and saved for the Explorer's editor. Every
// path is held to its checkout here, after links are followed, and a save
// lands only on the version the page read: the file is an agent's too.
//
// A save takes the file's place in one rename, so nobody meets half a file.
// It keeps the encoding, byte order mark, line ends, mode and, through a
// link, the link. Hard links to the file and its extended attributes stay
// with the old one.
import { createHash, randomUUID } from "node:crypto";
import { constants, type Stats } from "node:fs";
import { access, open, realpath, rename, rm } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, sep } from "node:path";

import type { EditableRead, EditableSaved, EditRefusal, HostFileSource, TextFormat } from "../shared/bridge.ts";
import type { AskHost } from "./hostFiles.ts";

export const MAX_EDIT_BYTES = 1536 * 1024;
/** Git's own store and the board's marker, as the engine's reads leave out (`HIDDEN_NAMES`). */
const HIDDEN = new Set([".git", ".commandslate-worktree.json"]);
const HOST_TIMEOUT_MS = 30_000;
const EOLS = /\r\n|\n|\r/g;

class Refused extends Error {
  constructor(
    readonly why: EditRefusal,
    readonly os?: string,
  ) {
    super(why);
  }
}

const refusal = (e: unknown): { why: EditRefusal; os?: string } => {
  if (e instanceof Refused) return e.os === undefined ? { why: e.why } : { why: e.why, os: e.os };
  const { code, message } = e as NodeJS.ErrnoException;
  if (code === "ENOENT" || code === "ENOTDIR") return { why: "missing" };
  // O_NOFOLLOW met a link put there since the path was resolved.
  if (code === "ELOOP") return { why: "outside" };
  return { why: "failed", os: message };
};

const versionOf = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");

// ---------------------------------------------------------------- the text

const BOMS: [TextFormat["encoding"], number[]][] = [
  ["utf8", [0xef, 0xbb, 0xbf]],
  ["utf16le", [0xff, 0xfe]],
  ["utf16be", [0xfe, 0xff]],
];

function encode(text: string, format: Pick<TextFormat, "encoding" | "bom">): Buffer {
  const mark = format.bom ? Buffer.from(BOMS.find(([encoding]) => encoding === format.encoding)![1]) : Buffer.alloc(0);
  const body = Buffer.from(text, format.encoding === "utf8" ? "utf8" : "utf16le");
  if (format.encoding === "utf16be") body.swap16();
  return Buffer.concat([mark, body]);
}

/** The line end most of [raw]'s lines have. */
function dominantEol(raw: string): TextFormat["eol"] {
  const counts = { "\n": 0, "\r\n": 0, "\r": 0 };
  for (const [eol] of raw.matchAll(EOLS)) counts[eol as TextFormat["eol"]]++;
  return counts["\r\n"] > counts["\n"] && counts["\r\n"] >= counts["\r"] ? "\r\n" : counts["\r"] > counts["\n"] ? "\r" : "\n";
}

/** [bytes] as text with its own line ends; refused when writing it back would not give the same bytes. */
function decode(bytes: Buffer): { raw: string; format: TextFormat } {
  if (bytes.length > MAX_EDIT_BYTES) throw new Refused("tooLarge");
  const marked = BOMS.find(([, mark]) => mark.every((byte, i) => bytes[i] === byte));
  const encoding = marked?.[0] ?? "utf8";
  if (encoding === "utf8" && bytes.includes(0)) throw new Refused("binary");
  const body = bytes.subarray(marked?.[1].length ?? 0);
  let raw: string;
  try {
    raw = new TextDecoder({ utf8: "utf-8", utf16le: "utf-16le", utf16be: "utf-16be" }[encoding], { fatal: true, ignoreBOM: true }).decode(body);
  } catch {
    throw new Refused("encoding");
  }
  if (raw.includes("\0")) throw new Refused("binary");
  const format = { encoding, bom: marked !== undefined, eol: dominantEol(raw) };
  if (!encode(raw, format).equals(bytes)) throw new Refused("encoding");
  return { raw, format };
}

const read = (bytes: Buffer, known?: string): EditableRead => {
  const version = versionOf(bytes);
  if (version === known) return { kind: "same" };
  const { raw, format } = decode(bytes);
  return { kind: "text", text: raw.replace(EOLS, "\n"), version, format };
};

/** What is there now, for a save that found another version: a file that became no text is told as that. */
const found = (bytes: Buffer): EditableRead => {
  try {
    return read(bytes);
  } catch (e) {
    return { kind: "refused", ...refusal(e) };
  }
};

/** How far ahead an edited line is looked for among the old ones. */
const LOOK_AHEAD = 400;

/**
 * [text], which has `\n` line ends, with the line ends [raw] has: one kind
 * all through, or in a file that mixes them each unedited line's own, and
 * for a new line the kind most have.
 */
function withEolsOf(raw: string, text: string): string {
  const eols = [...raw.matchAll(EOLS)].map(([eol]) => eol);
  const usual = dominantEol(raw);
  const lines = text.replace(EOLS, "\n").split("\n");
  if (eols.every((eol) => eol === usual)) return lines.join(usual);
  const old = raw.split(EOLS);
  const ends: (string | undefined)[] = [];
  let tail = 0;
  while (tail < Math.min(old.length, lines.length) && old[old.length - 1 - tail] === lines[lines.length - 1 - tail]) tail++;
  let at = 0;
  for (let i = 0; i < lines.length - tail; i++) {
    const ahead = old.slice(at, Math.min(at + LOOK_AHEAD, old.length - tail)).indexOf(lines[i]!);
    if (ahead >= 0) at += ahead + 1;
    ends.push(ahead >= 0 ? eols[at - 1] : undefined);
  }
  for (let i = tail; i > 0; i--) ends.push(eols[old.length - i]);
  return lines.map((line, i) => (i === lines.length - 1 ? line : line + (ends[i] ?? usual))).join("");
}

function bytesFor(text: string, format: TextFormat, raw: string | null): Buffer {
  if (text.includes("\0")) throw new Refused("binary");
  const bytes = encode(raw === null ? text.replace(EOLS, format.eol) : withEolsOf(raw, text), format);
  if (bytes.length > MAX_EDIT_BYTES) throw new Refused("tooLarge");
  return bytes;
}

// ---------------------------------------------------------------- the path

/** [path]'s parts when it may name a file of a checkout: relative, no `.` or `..`, nothing hidden. */
export function partsOf(path: unknown, platform: NodeJS.Platform = process.platform): string[] {
  if (typeof path !== "string" || !path || path.includes("\0") || isAbsolute(path) || path.startsWith("/")) throw new Refused("outside");
  // On Windows a `\` is a separator and a `:` a drive or a hidden stream.
  if (platform === "win32" && /[\\:]/.test(path)) throw new Refused("outside");
  const parts = path.split("/");
  if (parts.some((part) => !part || part === "." || part === ".." || HIDDEN.has(part.toLowerCase()))) throw new Refused("outside");
  return parts;
}

/** The real file [parts] name under [root], links followed; refused when it is outside it or among git's own. */
async function resolved(root: string, parts: string[]): Promise<string> {
  const top = await realpath(root);
  const target = await realpath(join(top, ...parts));
  const within = relative(top, target);
  if (!within || isAbsolute(within) || within.split(sep).some((part) => part === ".." || HIDDEN.has(part.toLowerCase()))) throw new Refused("outside");
  return target;
}

async function bytesAt(target: string): Promise<{ bytes: Buffer; info: Stats }> {
  // Neither a link put there since, nor a pipe that never answers.
  const file = await open(target, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    const info = await file.stat();
    if (!info.isFile()) throw new Refused("binary");
    if (info.size > MAX_EDIT_BYTES) throw new Refused("tooLarge");
    return { bytes: await file.readFile(), info };
  } finally {
    await file.close();
  }
}

// ---------------------------------------------------------------- this computer

export async function readText(root: string, path: unknown, known?: string): Promise<EditableRead> {
  try {
    return read((await bytesAt(await resolved(root, partsOf(path)))).bytes, known);
  } catch (e) {
    return { kind: "refused", ...refusal(e) };
  }
}

let last: Promise<unknown> = Promise.resolve();
/** One save at a time: two windows saving a file must not both find it unchanged. */
function inTurn<T>(run: () => Promise<T>): Promise<T> {
  const mine = last.then(run, run);
  last = mine.catch(() => undefined);
  return mine;
}

export const saveText = (root: string, path: unknown, text: string, expect: string | null, format: TextFormat): Promise<EditableSaved> =>
  inTurn(async () => {
    try {
      const parts = partsOf(path);
      if (expect === null) return await makeAgain(root, parts, text, format);
      return await saveOver(root, parts, text, expect);
    } catch (e) {
      const { why, os } = refusal(e);
      return why === "missing" ? { ok: false, why: "changed", now: { kind: "refused", why } } : { ok: false, why, os };
    }
  });

async function saveOver(root: string, parts: string[], text: string, expect: string): Promise<EditableSaved> {
  const target = await resolved(root, parts);
  const { bytes: old, info } = await bytesAt(target);
  if (versionOf(old) !== expect) return { ok: false, why: "changed", now: found(old) };
  const { raw, format } = decode(old);
  const bytes = bytesFor(text, format, raw);
  // A rename needs no leave from the file itself: one its owner made read-only stays as it is.
  await access(target, constants.W_OK);
  const part = join(dirname(target), `.${basename(target)}.${randomUUID()}.part`);
  try {
    const file = await open(part, "wx", 0o600);
    try {
      await file.writeFile(bytes);
      const made = await file.stat();
      // Before the mode, which a change of owner may cut.
      if (made.uid !== info.uid || made.gid !== info.gid) await file.chown(info.uid, info.gid).catch(() => file.chown(-1, info.gid).catch(() => undefined));
      await file.chmod(info.mode & 0o7777);
      await file.sync();
    } finally {
      await file.close();
    }
    // An agent may have written it, or moved a folder, while the part was.
    const again = await resolved(root, parts);
    if (again !== target) return { ok: false, why: "changed", now: await readText(root, parts.join("/")) };
    const now = (await bytesAt(target)).bytes;
    if (versionOf(now) !== expect) return { ok: false, why: "changed", now: found(now) };
    await rename(part, target);
    return { ok: true, version: versionOf(bytes) };
  } finally {
    await rm(part, { force: true });
  }
}

/** Writes a file that was deleted while it was edited, only where none is. */
async function makeAgain(root: string, parts: string[], text: string, format: TextFormat): Promise<EditableSaved> {
  const top = await realpath(root);
  const folder = parts.length > 1 ? await resolved(root, parts.slice(0, -1)) : top;
  const bytes = bytesFor(text, format, null);
  const target = join(folder, parts.at(-1)!);
  let file;
  try {
    // `x` follows no link and writes over nothing.
    file = await open(target, "wx");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
    return { ok: false, why: "changed", now: await readText(root, parts.join("/")) };
  }
  let done = false;
  try {
    await file.writeFile(bytes);
    await file.sync();
    done = true;
  } finally {
    await file.close();
    if (!done) await rm(target, { force: true });
  }
  return { ok: true, version: versionOf(bytes) };
}

// ---------------------------------------------------------------- a paired computer

async function hostBytes(ask: AskHost, environmentId: string, source: HostFileSource): Promise<Buffer> {
  const answer = await ask(environmentId, { type: "getFile", ...source, offset: 0 }, HOST_TIMEOUT_MS);
  if (!answer.ok) throw /no such (file|checkout)/.test(answer.reason) ? new Refused("missing") : new Refused("failed", answer.reason);
  if (answer.reply.type !== "fileData") throw new Refused("failed", `answered ${answer.reply.type}`);
  if (answer.reply.size > MAX_EDIT_BYTES) throw new Refused("tooLarge");
  return Buffer.from(answer.reply.data, "base64");
}

export async function readHostText(ask: AskHost, environmentId: string, source: HostFileSource, known?: string): Promise<EditableRead> {
  try {
    // The engine there holds it to that computer's own rules too.
    partsOf(source.path, "linux");
    return read(await hostBytes(ask, environmentId, source), known);
  } catch (e) {
    return { kind: "refused", ...refusal(e) };
  }
}

/** As `saveText`, on [environmentId]: its engine checks the version again as it writes (fedit1), so the caller first makes sure it can. */
export async function saveHostText(ask: AskHost, environmentId: string, source: HostFileSource, text: string, expect: string | null, format: TextFormat): Promise<EditableSaved> {
  const changed = async (): Promise<EditableSaved | null> => {
    const now = await readHostText(ask, environmentId, source, expect ?? undefined);
    // Said to be missing with nothing expected, or still the same: the write failed for a reason of its own.
    if (now.kind === "same" || (now.kind === "refused" && (now.why === "failed" || expect === null))) return null;
    return { ok: false, why: "changed", now };
  };
  try {
    // The engine there holds it to that computer's own rules too.
    partsOf(source.path, "linux");
    let raw: string | null = null;
    let as = format;
    if (expect !== null) {
      const old = await hostBytes(ask, environmentId, source);
      if (versionOf(old) !== expect) return { ok: false, why: "changed", now: found(old) };
      ({ raw, format: as } = decode(old));
    }
    const bytes = bytesFor(text, as, raw);
    const body = { type: "putFile" as const, ...source, offset: 0, data: bytes.toString("base64"), ...(expect !== null && { expect }) };
    const answer = await ask(environmentId, body, HOST_TIMEOUT_MS);
    if (answer.ok) return { ok: true, version: versionOf(bytes) };
    return (await changed()) ?? { ok: false, why: "failed", os: answer.reason };
  } catch (e) {
    const { why, os } = refusal(e);
    return why === "missing" ? { ok: false, why: "changed", now: { kind: "refused", why } } : { ok: false, why, os };
  }
}
