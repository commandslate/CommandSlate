// This computer's copies of files shown by chats on other computers (env1),
// which `localFiles.ts` serves, opens and saves as it does a local chat's.
//
// A copy is fetched from the computer the chat runs on the first time, then
// checked with it (at most every `HOST_COPY_RECHECK_MS`) by the stamp it gave
// the copy, and fetched again only when the file there has changed. While
// that computer cannot be reached the copy held is used. The copies of a
// computer go when it is removed (`forgetHostCopies`), and the app sweeps
// those of computers no longer paired and those unused for 30 days
// (`sweepHostCopies`).
import { createHash, randomBytes } from "node:crypto";
import { mkdir, readdir, readFile, rename, rm, stat, utimes, writeFile } from "node:fs/promises";
import { join, sep } from "node:path";

/** What the computer a chat runs on answers for one of its files (`shownFileData`). */
export type HostFileAnswer = {
  /** The file's bytes; empty when [unchanged]. */
  bytes: Buffer;
  /** Its size and modification time there; absent from a host older than stamps. */
  stamp?: string;
  /** The copy whose stamp was sent is current: no bytes came. */
  unchanged?: boolean;
};

/**
 * Reads a file a chat on another computer holds: that computer's engine
 * answers only for its chats' own `shown/` and `dropped/` folders. With
 * [unlessStamp] it answers `unchanged` when the file still has that stamp.
 * Null when it has no such file or cannot be reached.
 */
export type HostFile = (environmentId: string, path: string, unlessStamp?: string) => Promise<HostFileAnswer | null>;

/** Where the copies are kept. */
export const hostCopiesDir = (dataDir: string): string => join(dataDir, "environments", "shown");
/** An environment's id as the app makes them (`environmentManager.ts`): the only names its copies' folders have. */
const ENVIRONMENT_ID = /^env-[0-9a-f]{6,32}$/;
/** A held copy is checked with its computer at most this often; between checks it is read as it is. */
export const HOST_COPY_RECHECK_MS = 30_000;
/** A copy not used for this long is swept. */
export const HOST_COPY_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;
/** A part file older than this is a fetch that never finished. */
const PART_MAX_AGE_MS = 60 * 60 * 1000;
const PART = ".part-";

const fetching = new Map<string, Promise<string | null>>();
/** When each copy was last checked with its computer, this run. */
const checked = new Map<string, number>();

/** Forgets when the copies below [folder] were checked, so the next read checks again. */
function uncheck(folder: string): void {
  for (const file of [...checked.keys()]) if (file.startsWith(folder + sep)) checked.delete(file);
}

/**
 * Each copy sits in a folder of its own, `<environment>/<key>/<name>`, beside
 * `<environment>/<key>.json`, which holds the stamp the host gave it. The
 * stamp is kept out of the copy's folder, so no file a host names can be
 * taken for it.
 */
function placeOf(dataDir: string, environmentId: string, path: string): { folder: string; file: string; meta: string } {
  const name = (path.replace(/\\/g, "/").split("/").pop() ?? "").replace(/[^\w.\- ]/g, "_").slice(-120);
  const key = createHash("sha256").update(path).digest("hex").slice(0, 16);
  const folder = join(hostCopiesDir(dataDir), environmentId, key);
  // Never `.`, `..`, nothing, or a name a part file could have.
  const safe = !name || /^\.+$/.test(name) || name.startsWith(PART) ? "file" : name;
  return { folder, file: join(folder, safe), meta: `${folder}.json` };
}

async function readStamp(meta: string): Promise<string | undefined> {
  try {
    const held = JSON.parse(await readFile(meta, "utf8")) as { stamp?: unknown };
    return typeof held.stamp === "string" ? held.stamp : undefined;
  } catch {
    return undefined;
  }
}

/**
 * This computer's copy of [path], a file a chat on [environmentId] shows:
 * its path here, or null when there is none and it cannot be fetched.
 */
export function hostCopy(dataDir: string, hostFile: HostFile, environmentId: string, path: string, now: () => number = Date.now): Promise<string | null> {
  if (!ENVIRONMENT_ID.test(environmentId) || typeof path !== "string" || !path || path.length > 4096) return Promise.resolve(null);
  const { folder, file, meta } = placeOf(dataDir, environmentId, path);
  const under = fetching.get(file);
  if (under) return under;
  const job = (async () => {
    const held = await stat(file).then((s) => s.isFile(), () => false);
    const last = checked.get(file);
    if (held && last !== undefined && now() - last < HOST_COPY_RECHECK_MS) return file;
    const stamp = held ? await readStamp(meta) : undefined;
    const answer = await hostFile(environmentId, path, stamp).catch(() => null);
    // Out of reach, or the file is gone there: the copy held still shows, if there is one.
    if (!answer) return held ? file : null;
    if (answer.unchanged) {
      if (!held) return null;
      checked.set(file, now());
      // A copy's age is when it was last checked, which the sweep goes by.
      const at = new Date(now());
      await utimes(meta, at, at).catch(() => undefined);
      return file;
    }
    await mkdir(folder, { recursive: true });
    // Written beside it and renamed over it, so a reader never meets half a file.
    const part = join(folder, `${PART}${randomBytes(6).toString("hex")}`);
    try {
      await writeFile(part, answer.bytes);
      await rename(part, file);
    } catch (e) {
      await rm(part, { force: true });
      throw e;
    }
    // The stamp after the copy: a stamp is never beside an older copy than its own.
    await writeFile(meta, JSON.stringify({ stamp: answer.stamp ?? null }));
    const at = new Date(now());
    await utimes(meta, at, at).catch(() => undefined);
    checked.set(file, now());
    return file;
  })().catch(() => null);
  fetching.set(file, job);
  void job.finally(() => fetching.delete(file));
  return job;
}

/** Deletes every copy kept of [environmentId]'s files: called as that computer is removed. */
export async function forgetHostCopies(dataDir: string, environmentId: string): Promise<void> {
  if (!ENVIRONMENT_ID.test(environmentId)) return;
  const folder = join(hostCopiesDir(dataDir), environmentId);
  uncheck(folder);
  await rm(folder, { recursive: true, force: true });
}

/**
 * Sweeps the copies: every computer's that is no longer paired
 * ([pairedIds]), each copy not checked for [maxAgeMs], any copy or stamp left
 * without the other, and parts of fetches that never finished. Never throws.
 */
export async function sweepHostCopies(dataDir: string, pairedIds: readonly string[], maxAgeMs = HOST_COPY_MAX_AGE_MS, now = Date.now()): Promise<void> {
  const root = hostCopiesDir(dataDir);
  for (const entry of await readdir(root, { withFileTypes: true }).catch(() => [])) {
    const place = join(root, entry.name);
    if (!entry.isDirectory() || !pairedIds.includes(entry.name)) {
      uncheck(place);
      await rm(place, { recursive: true, force: true }).catch(() => undefined);
      continue;
    }
    const keys = new Set((await readdir(place).catch(() => [])).map((name) => name.replace(/\.json$/, "")));
    for (const key of keys) {
      const folder = join(place, key);
      const meta = `${folder}.json`;
      const used = await stat(meta).then((s) => (s.isFile() ? s.mtimeMs : null), () => null);
      const copy = await stat(folder).then((s) => s.isDirectory(), () => false);
      if (used !== null && copy && now - used < maxAgeMs) {
        for (const left of await readdir(folder).catch(() => [])) {
          if (!left.startsWith(PART)) continue;
          const at = await stat(join(folder, left)).then((s) => s.mtimeMs, () => now);
          if (now - at >= PART_MAX_AGE_MS) await rm(join(folder, left), { force: true }).catch(() => undefined);
        }
        continue;
      }
      uncheck(folder);
      await rm(folder, { recursive: true, force: true }).catch(() => undefined);
      await rm(meta, { recursive: true, force: true }).catch(() => undefined);
    }
  }
}
