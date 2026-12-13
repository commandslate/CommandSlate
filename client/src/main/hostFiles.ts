// Files between this computer and a paired one (files1): a file here sent
// to the other computer in pieces (`putFile`), into its space's `dropped/`
// (what a chat there attaches) or into a thread's checkout; and a file of a
// thread's checkout there copied here (`getFile`), to keep, open or drag out.
//
// The engine there keeps every write and read inside the thread's own
// checkouts; this side only reads the file it was handed and writes copies
// under its own folder or where the operator chose.
import { createHash, randomBytes } from "node:crypto";
import { mkdir, open, rename, rm, stat } from "node:fs/promises";
import { join } from "node:path";

import type { Answer, HostFileSource, HostFileTarget, RequestBody } from "../shared/bridge.ts";
import { safeDropName } from "./pluginDrops.ts";

/** Asks [environmentId]'s engine. */
export type AskHost = (environmentId: string, body: RequestBody, timeoutMs: number) => Promise<Answer>;

/** One piece's bytes: the engine takes at most 4 MiB. */
export const PIECE_BYTES = 4 * 1024 * 1024;
/** The largest file sent or copied: past this the link is the wrong road. */
export const MAX_HOST_FILE_BYTES = 2 * 1024 * 1024 * 1024;
const PIECE_TIMEOUT_MS = 120_000;

/** Where the file went there; when it did not, why, and whether it was never a file here. */
export type Sent = { ok: true; path: string } | { ok: false; reason: string; missing?: boolean };

const refused = (answer: Answer): string => (answer.ok ? `answered ${answer.reply.type}` : answer.reason);

/**
 * Sends [localPath] to [environmentId]: into [target]'s checkout file, or
 * into its space's `dropped/` under the file's own name. Answers where it is
 * there: absolute for `dropped/`, relative to the checkout otherwise.
 */
export async function sendToHost(ask: AskHost, environmentId: string, localPath: string, target: HostFileTarget): Promise<Sent> {
  let file;
  try {
    const info = await stat(localPath);
    if (!info.isFile()) return { ok: false, reason: "not a file" };
    if (info.size > MAX_HOST_FILE_BYTES) return { ok: false, reason: "too large to send" };
    file = await open(localPath, "r");
  } catch (e) {
    const missing = (e as NodeJS.ErrnoException).code === "ENOENT";
    return { ok: false, reason: e instanceof Error ? e.message : String(e), ...(missing && { missing }) };
  }
  try {
    const into = target.threadId
      ? { threadId: target.threadId, repo: target.repo ?? "", path: target.path ?? "", replace: target.replace === true }
      : {};
    let name = safeDropName(localPath);
    let offset = 0;
    let where = "";
    const buffer = Buffer.alloc(PIECE_BYTES);
    // An empty file is still one piece, so it is made there.
    do {
      const { bytesRead } = await file.read(buffer, 0, PIECE_BYTES, offset);
      const body = { type: "putFile", workspaceDir: target.workspaceDir, name, offset, data: buffer.subarray(0, bytesRead).toString("base64"), ...into };
      const answer = await ask(environmentId, body as RequestBody, PIECE_TIMEOUT_MS);
      if (!answer.ok || answer.reply.type !== "filePut") return { ok: false, reason: refused(answer) };
      where = answer.reply.path;
      if (answer.reply.name) name = answer.reply.name;
      offset += bytesRead;
      if (bytesRead < PIECE_BYTES) break;
    } while (true);
    return { ok: true, path: where };
  } finally {
    await file.close();
  }
}

/** Where copies of other computers' checkout files are kept. */
export const hostFilesDir = (dataDir: string): string => join(dataDir, "environments", "files");

/** Deletes every kept copy of [environmentId]'s checkout files: called as that computer is removed. */
export async function forgetHostFiles(dataDir: string, environmentId: string): Promise<void> {
  if (!/^[\w-]+$/.test(environmentId)) return;
  await rm(join(hostFilesDir(dataDir), environmentId), { recursive: true, force: true });
}

/** This computer's place for a copy of [source]: a folder of its own, named after the file. */
export function copyPlaceOf(dataDir: string, environmentId: string, source: HostFileSource): string {
  const key = createHash("sha256")
    .update(JSON.stringify([source.workspaceDir, source.threadId ?? "", source.folder ?? "", source.teammateId ?? "", source.repo, source.path]))
    .digest("hex")
    .slice(0, 16);
  return join(hostFilesDir(dataDir), environmentId.replace(/[^\w-]/g, "_"), key, safeDropName(source.path));
}

/**
 * Copies [source], a file of a thread's checkout on [environmentId], to
 * [dest] here: written beside it and renamed over it, so nobody meets half a
 * file. Answers [dest], or null when it could not be copied.
 */
export async function copyFromHost(ask: AskHost, environmentId: string, source: HostFileSource, dest: string): Promise<string | null> {
  const part = `${dest}.part-${randomBytes(6).toString("hex")}`;
  await mkdir(join(dest, ".."), { recursive: true });
  const file = await open(part, "w");
  let done = false;
  try {
    let offset = 0;
    for (;;) {
      const body = { type: "getFile", ...source, offset };
      const answer = await ask(environmentId, body as RequestBody, PIECE_TIMEOUT_MS);
      if (!answer.ok || answer.reply.type !== "fileData") return null;
      const piece = Buffer.from(answer.reply.data, "base64");
      if (answer.reply.size > MAX_HOST_FILE_BYTES) return null;
      if (piece.length > 0) await file.write(piece, 0, piece.length, offset);
      offset += piece.length;
      if (piece.length === 0 || offset >= answer.reply.size) break;
    }
    await file.close();
    await rename(part, dest);
    done = true;
    return dest;
  } finally {
    if (!done) {
      await file.close().catch(() => undefined);
      await rm(part, { force: true });
    }
  }
}
