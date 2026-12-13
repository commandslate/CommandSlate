// The Archive's threads as it lists them: narrowed by what is typed in its
// search, then grouped by when each was archived, newest first. Pure, so the
// rules are tested apart from React.
import type { ThreadRecord } from "../../engine/wire.ts";
import { branchLine, repoLine, subtreeOf } from "./threadGroups.ts";

export type ArchiveWhen = "today" | "yesterday" | "week" | "month" | "older";

export const ARCHIVE_WHENS: readonly ArchiveWhen[] = ["today", "yesterday", "week", "month", "older"];

export type ArchiveGroup = { when: ArchiveWhen; threads: ThreadRecord[] };

const DAY = 24 * 60 * 60 * 1000;

/** When [thread] was archived (or, from before that was kept, last active). */
export const archivedWhen = (thread: ThreadRecord): string => thread.archivedAt ?? thread.lastActiveAt ?? thread.createdAt ?? "";

/** Which group an archive time falls in, counted in whole local days back from [now]. */
export function whenOf(iso: string, now: Date): ArchiveWhen {
  const at = Date.parse(iso);
  if (Number.isNaN(at)) return "older";
  const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  if (at >= midnight) return "today";
  if (at >= midnight - DAY) return "yesterday";
  if (at >= midnight - 6 * DAY) return "week";
  if (at >= midnight - 29 * DAY) return "month";
  return "older";
}

/** Whether [thread] matches [query]: every word of it found in its title, repos or branches, case aside. */
export function matches(thread: ThreadRecord, query: string): boolean {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return true;
  const text = [thread.title ?? "", repoLine(thread), branchLine(thread), ...(thread.folders ?? [])].join(" ").toLowerCase();
  return words.every((word) => text.includes(word));
}

/**
 * [threads] that match [query], newest archived first, in their groups; a
 * group with none is left out. A thread matches too when a sub-thread under
 * it (in [subThreads], at any depth) does, since they are drawn under it.
 */
export function archiveGroups(threads: ThreadRecord[], query: string, now: Date, subThreads: ReadonlyMap<string, ThreadRecord[]> = new Map()): ArchiveGroup[] {
  const kept = threads.filter((t) => [t, ...subtreeOf(t.id, subThreads)].some((one) => matches(one, query))).sort((a, b) => archivedWhen(b).localeCompare(archivedWhen(a)));
  const groups = new Map<ArchiveWhen, ThreadRecord[]>();
  for (const thread of kept) {
    const when = whenOf(archivedWhen(thread), now);
    groups.set(when, [...(groups.get(when) ?? []), thread]);
  }
  return ARCHIVE_WHENS.flatMap((when) => (groups.has(when) ? [{ when, threads: groups.get(when)! }] : []));
}
