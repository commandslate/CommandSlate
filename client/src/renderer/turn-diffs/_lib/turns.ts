// Turn diffs' reads: the open thread's turns that changed a file, from its
// checkpoint log (the one still running among them), and what one turn
// changed in each repo.
//
// `live` and `failed` are the engine's turns contract; they are typed here
// because the generated wire.ts carries the reply as a loose record.
import { threadWork, turnPatch } from "../../store.ts";
import { parsePatch, type PatchFile } from "./patch.ts";

type TurnRepo = {
  name: string;
  files: number;
  added: number;
  removed: number;
  /** Git could not read this repo's span; its counts are then 0. */
  failed?: boolean;
};
export type Turn = {
  id: string;
  /** Its place in the thread, counting from 1. */
  number: number;
  /** What the operator asked, cut short; absent when the transcript no longer has it. */
  prompt?: string;
  /** When it started, epoch ms; absent from an earlier engine. */
  startedAt?: number;
  /** 0 while the turn runs. */
  endedAt: number;
  /** The thread's open turn: from its start checkpoint to the working tree now. At most one, the newest. */
  live?: boolean;
  repos: TurnRepo[];
  /** An earlier engine's spelling of `live`, asked for with `live`; `endedAt` is then when it was read. listTurns turns it into `live`. */
  running?: boolean;
};
type TurnList = { turns: Turn[]; truncated: boolean };

/** A turn's changes in one repo; `files` is null when git could not be read, and `error` says why. */
type RepoDiff = { repo: string; files: PatchFile[] | null; truncated: boolean; error?: string };

/** One changed file and the repo it is in. */
export type Entry = { repo: string; file: PatchFile };

/** How a file is named across the panel: its repo, then its path. */
export const entryKey = (entry: Entry): string => `${entry.repo}\n${entry.file.path}`;

/** Above this many changed lines a file starts folded. */
export const FOLD_OVER = 400;

/** How often a running turn's list and diff are read again: its working tree moves with no checkpoint to say so. */
export const LIVE_EVERY_MS = 4000;

/** Each thread's last list, so a panel opened again starts from it instead of from nothing. */
const lastLists = new Map<string, TurnList>();

/** The last list read for [threadId], if any. */
export const lastTurns = (threadId: string): TurnList | undefined => lastLists.get(threadId);

/**
 * The turns, oldest first. [live] asks an engine that lists the running
 * turn only on request for it (one that lists it anyway ignores the ask);
 * either spelling of it comes back as `live`. A read that fails keeps the
 * last list rather than reporting no turns; null only when there never was one.
 */
export async function listTurns(threadId: string, live: boolean): Promise<TurnList | null> {
  let answer: TurnList | null = null;
  try {
    answer = await threadWork<TurnList>("turns", { live });
  } catch {
    answer = null;
  }
  if (!answer) return lastLists.get(threadId) ?? null;
  const turns = (answer.turns ?? []).map((t) => (t.running && !t.live ? { ...t, live: true } : t)).sort((a, b) => a.number - b.number);
  const list = { ...answer, turns };
  lastLists.set(threadId, list);
  return list;
}

/** A sign of what a turn holds, so its diffs are reread when the counts move (a live turn writing on). */
export const turnSign = (turn: Turn): string => `${turn.id} ${turn.repos.map((r) => `${r.name}:${r.files}:${r.added}:${r.removed}:${r.failed ? 1 : 0}`).join(",")}`;

export async function loadTurn(turn: Turn, hideWhitespace: boolean): Promise<RepoDiff[]> {
  return Promise.all(
    turn.repos.map(async (repo): Promise<RepoDiff> => {
      // The engine already found this span unreadable; asking again would only fail again.
      if (repo.failed) return { repo: repo.name, files: null, truncated: false };
      const answer = await turnPatch(turn.id, repo.name, hideWhitespace);
      if ("error" in answer) return { repo: repo.name, files: null, truncated: false, error: answer.error };
      try {
        return { repo: repo.name, files: parsePatch(answer.patch), truncated: answer.truncated };
      } catch (e) {
        return { repo: repo.name, files: null, truncated: false, error: e instanceof Error ? e.message : String(e) };
      }
    }),
  );
}

/** The turn's whole patch; several repos each say whose theirs is. */
export function patchOf(diffs: RepoDiff[]): string {
  const parts = diffs.map((d) => ({ repo: d.repo, patch: (d.files ?? []).map((f) => f.raw).join("") })).filter((p) => p.patch.trim());
  return parts.map((p) => (diffs.length > 1 ? `# ${p.repo}\n${p.patch}` : p.patch)).join("\n");
}

/** What is typed into the composer to ask about a file: words for the agent, so not translated. */
export const askAbout = (path: string, repo: string, turn: number): string => `About \`${path}\` in ${repo}, as you changed it in turn ${turn}: `;

/** A prompt's first line, short enough for a menu. */
export function oneLine(prompt: string | undefined): string | undefined {
  const line = prompt?.trim().split("\n")[0].trim();
  if (!line) return undefined;
  return line.length > 80 ? `${line.slice(0, 79)}…` : line;
}
