// What closing threads takes with them, for the close dialogs: the engine's
// answer to previewThreadRemoval, or, when it cannot give one, the sub-threads
// the client's own records show. Pure, so the counting is tested without React.
import type { RemovedSubThread, ThreadRecord, ThreadRemovalReply, UnmergedWork } from "../../../engine/wire.ts";

/** One thread, the closed one or a sub-thread, holding work not merged into its base. */
export type WorkHolder = { id: string; title: string; unmerged: UnmergedWork[] };

/** What closing the selection also closes, and what it would lose. */
export type Removal = {
  /** Sub-threads that close too, at every depth, none of them in the selection itself. */
  subThreads: { id: string; title: string }[];
  /** Threads (selected or not) with unmerged work; only those the engine read. */
  holders: WorkHolder[];
  /** The engine could not answer, so the sub-threads come from the client's records and unmerged work is unknown. */
  counted: boolean;
};

export const NO_REMOVAL: Removal = { subThreads: [], holders: [], counted: false };

/** The engine's answer for one thread, shaped as [fromRecords] shapes the fallback. */
export type Preview = Pick<ThreadRemovalReply, "threadId" | "unmerged" | "subThreads"> & { counted?: boolean };

/** Every descendant of [rootId] in [threads], parents before children, each once. */
export function descendantsOf(threads: ThreadRecord[], rootId: string): RemovedSubThread[] {
  const kids = new Map<string, ThreadRecord[]>();
  for (const t of threads) if (t.parentId) kids.set(t.parentId, [...(kids.get(t.parentId) ?? []), t]);
  const seen = new Set([rootId]);
  const out: RemovedSubThread[] = [];
  let level = [rootId];
  for (let depth = 1; level.length > 0; depth++) {
    const next: string[] = [];
    for (const id of level) {
      for (const t of kids.get(id) ?? []) {
        if (seen.has(t.id)) continue;
        seen.add(t.id);
        out.push({ id: t.id, title: t.title ?? "", parentId: id, depth, unmerged: [] });
        next.push(t.id);
      }
    }
    level = next;
  }
  return out;
}

/** A preview from the client's thread records, for an engine that does not answer. */
export const previewFromRecords = (threads: ThreadRecord[], threadId: string): Preview => ({ threadId, unmerged: [], subThreads: descendantsOf(threads, threadId), counted: true });

/**
 * One removal for the [selected] threads from their [previews]. A sub-thread
 * under two selected ancestors, or under one that is selected too, counts
 * once, and a selected thread is never counted as a sub-thread of another.
 */
export function mergeRemovals(selected: ThreadRecord[], previews: Preview[]): Removal {
  const chosen = new Set(selected.map((t) => t.id));
  const titles = new Map(selected.map((t) => [t.id, t.title]));
  const subs = new Map<string, { id: string; title: string }>();
  const held = new Map<string, WorkHolder>();
  const hold = (id: string, title: string, unmerged: UnmergedWork[]) => {
    if (unmerged.length > 0 && !held.has(id)) held.set(id, { id, title, unmerged });
  };
  for (const p of previews) {
    hold(p.threadId, titles.get(p.threadId) ?? "", p.unmerged);
    for (const s of p.subThreads) {
      if (!chosen.has(s.id) && !subs.has(s.id)) subs.set(s.id, { id: s.id, title: s.title });
      hold(s.id, s.title, s.unmerged);
    }
  }
  return { subThreads: [...subs.values()], holders: [...held.values()], counted: previews.some((p) => p.counted) };
}
