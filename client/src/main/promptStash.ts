// Drafts set aside from a composer, kept in `<data>/prompt-stash/` until the
// operator takes them back or removes them. `prompts.json` is the list; a
// folder beside it holds a prompt's own copies of files that were only a
// handover in the temp folder (a pasted picture), which the OS may clear.
//
// Nothing here drops a prompt unasked: a full list refuses the next one, and
// a list that cannot be read is moved aside, never written over.
import { randomUUID } from "node:crypto";
import { access, copyFile, mkdir, open, readdir, readFile, realpath, rename, rm, stat, utimes } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, sep } from "node:path";

import type { PromptDraft, PromptKept, StashedPrompt } from "../shared/bridge.ts";

export const MAX_STASHED = 100;
/** How long a taken prompt's file copies stay: a box, a queue or a rewound message may still name them. */
const COPIES_KEPT_MS = 30 * 24 * 60 * 60 * 1000;
/** The temp folders `savePasted` and `saveDropped` hand files over in. */
const HANDOVER = /^commandslate-(pasted|dropped)-/;

const strings = (value: unknown): string[] => (Array.isArray(value) ? value.filter((each): each is string => typeof each === "string") : []);
const objects = <T>(value: unknown): T[] => (Array.isArray(value) ? value.filter((each) => each !== null && typeof each === "object") : []) as T[];

/** What a page sent, held to a draft's shape. */
function draftOf(value: unknown): PromptDraft {
  const d = (value && typeof value === "object" ? value : {}) as Record<string, unknown>;
  return {
    text: typeof d.text === "string" ? d.text : "",
    files: strings(d.files).filter((path) => isAbsolute(path)),
    quotes: objects(d.quotes),
    refs: objects(d.refs),
    ...(strings(d.repos).length > 0 && { repos: strings(d.repos) }),
    ...(d.research === true && { research: true }),
    ...(d.diagram === true && { diagram: true }),
    ...(typeof d.workspaceDir === "string" && { workspaceDir: d.workspaceDir }),
    ...(typeof d.from === "string" && d.from && { from: d.from }),
  };
}

export type PromptStash = {
  list(): Promise<StashedPrompt[]>;
  keep(draft: unknown): Promise<PromptKept>;
  /** Takes [id] off the list; false when it was gone. [deleteFiles] when nothing will use its copies. */
  remove(id: string, deleteFiles: boolean): Promise<boolean>;
  /** Deletes the copies no prompt names, once old. */
  sweep(now?: number): Promise<void>;
};

export function createPromptStash(dataDir: string): PromptStash {
  const folder = join(dataDir, "prompt-stash");
  const file = join(folder, "prompts.json");

  // One change at a time: each reads the list the last one wrote.
  let last: Promise<unknown> = Promise.resolve();
  const inTurn = <T>(run: () => Promise<T>): Promise<T> => {
    const mine = last.then(run, run);
    last = mine.catch(() => undefined);
    return mine;
  };

  const read = async (): Promise<StashedPrompt[]> => {
    let raw: string;
    try {
      raw = await readFile(file, "utf8");
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw e;
    }
    try {
      const { prompts } = JSON.parse(raw) as { prompts: unknown };
      if (!Array.isArray(prompts)) throw new Error("no list of prompts");
      return objects<Record<string, unknown>>(prompts).map((p) => ({ ...draftOf(p), id: String(p.id), at: Number(p.at) || 0 }));
    } catch {
      await rename(file, join(folder, `prompts.unreadable-${Date.now()}.json`));
      return [];
    }
  };

  const write = async (prompts: StashedPrompt[]): Promise<void> => {
    await mkdir(folder, { recursive: true, mode: 0o700 });
    const part = `${file}.${randomUUID()}.part`;
    try {
      const out = await open(part, "wx", 0o600);
      try {
        await out.writeFile(JSON.stringify({ prompts }));
        await out.sync();
      } finally {
        await out.close();
      }
      await rename(part, file);
    } catch (e) {
      await rm(part, { force: true });
      throw e;
    }
  };

  /** [path], or this stash's copy of it under [id] when it is only a handover in the temp folder. */
  const held = async (path: string, id: string, index: number): Promise<string> => {
    const real = await realpath(path).catch(() => null);
    if (!real) return path;
    const parent = dirname(real);
    if (!HANDOVER.test(basename(parent)) || dirname(parent) !== (await realpath(tmpdir()))) return path;
    // A folder each, so two pictures pasted at once keep their own names.
    const into = join(folder, id, String(index));
    await mkdir(into, { recursive: true, mode: 0o700 });
    const copy = join(into, basename(real));
    await copyFile(real, copy);
    return copy;
  };

  const exists = (path: string) => access(path).then(() => true, () => false);

  return {
    list: () =>
      inTurn(async () => {
        const prompts = await read();
        return Promise.all(
          prompts.map(async (prompt) => {
            const there = await Promise.all(prompt.files.map(exists));
            const missing = prompt.files.filter((_, i) => !there[i]);
            return missing.length > 0 ? { ...prompt, missing } : prompt;
          }),
        );
      }),
    keep: (value) =>
      inTurn(async () => {
        const draft = draftOf(value);
        if (!draft.text.trim() && draft.files.length + draft.quotes.length + draft.refs.length === 0) return { ok: false, why: "empty" };
        const id = randomUUID();
        try {
          const others = await read();
          if (others.length >= MAX_STASHED) return { ok: false, why: "full" };
          const files: string[] = [];
          for (const [index, path] of draft.files.entries()) files.push(await held(path, id, index));
          await write([{ ...draft, files, id, at: Date.now() }, ...others]);
          return { ok: true, id };
        } catch (e) {
          await rm(join(folder, id), { recursive: true, force: true }).catch(() => undefined);
          return { ok: false, why: "failed", os: e instanceof Error ? e.message : String(e) };
        }
      }),
    remove: (id, deleteFiles) =>
      inTurn(async () => {
        const prompts = await read();
        const gone = prompts.find((prompt) => prompt.id === id);
        if (!gone) return false;
        await write(prompts.filter((prompt) => prompt !== gone));
        const copies = join(folder, gone.id);
        // Only a folder this stash named: an id read from the file is not a path.
        if (!/^[\w-]+$/.test(gone.id)) return true;
        if (deleteFiles) await rm(copies, { recursive: true, force: true }).catch(() => undefined);
        // The sweep counts from when it was taken, not from when it was kept.
        else await utimes(copies, new Date(), new Date()).catch(() => undefined);
        return true;
      }),
    sweep: (now = Date.now()) =>
      inTurn(async () => {
        const prompts = await read();
        const named = (path: string) => prompts.some((p) => p.id === basename(path) || p.files.some((f) => f.startsWith(path + sep)));
        for (const entry of await readdir(folder, { withFileTypes: true }).catch(() => [])) {
          const path = join(folder, entry.name);
          if (!entry.isDirectory() || named(path)) continue;
          if (now - (await stat(path)).mtimeMs > COPIES_KEPT_MS) await rm(path, { recursive: true, force: true });
        }
      }),
  };
}
