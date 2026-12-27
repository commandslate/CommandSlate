// The threads the engine keeps out of the main list (shelf1): snoozed until a
// time, or tidied away. The marks are on a family's top thread alone, so a
// sub-thread, or an attempt asked for in a thread, stands wherever that one does.
import type { ThreadRecord } from "../../engine/wire.ts";
import { l10n } from "../l10n.ts";

export type Shelf = "snoozed" | "tidied";

type ById = ReadonlyMap<string, ThreadRecord>;

const byIdOf = (threads: readonly ThreadRecord[]): ById => new Map(threads.map((t) => [t.id, t]));

function topIn(thread: ThreadRecord, byId: ById): ThreadRecord {
  const seen = new Set([thread.id]);
  let at = thread;
  for (;;) {
    const above = at.parentId ?? at.attemptRoot;
    const up = above ? byId.get(above) : undefined;
    if (!up || !up.archivedAt !== !at.archivedAt || seen.has(up.id)) return at;
    seen.add(up.id);
    at = up;
  }
}

/** The top thread [thread] is listed under among [threads], which its snooze and tidying are kept on: itself for one of its own. */
export const topThreadOf = (thread: ThreadRecord, threads: readonly ThreadRecord[]): ThreadRecord => topIn(thread, byIdOf(threads));

/** The shelf a top thread is on, or none while it is in the list. An archived one is the Archive's. */
export const shelfOf = (top: ThreadRecord): Shelf | undefined => (top.archivedAt ? undefined : top.snoozed ? "snoozed" : top.tidied ? "tidied" : undefined);

/** [threads] by where they are listed: the main list (and the Archive), Snoozed, and Tidied away, each family whole. */
export function shelve(threads: ThreadRecord[]): { listed: ThreadRecord[] } & Record<Shelf, ThreadRecord[]> {
  const out = { listed: [] as ThreadRecord[], snoozed: [] as ThreadRecord[], tidied: [] as ThreadRecord[] };
  // Nothing away is the usual case, and keeps the very same list.
  if (!threads.some(shelfOf)) return { ...out, listed: threads };
  const byId = byIdOf(threads);
  for (const thread of threads) out[shelfOf(topIn(thread, byId)) ?? "listed"].push(thread);
  return out;
}

/** A shelf's order: the next to come back first, and the newest tidied first. */
export const shelfOrder = (a: ThreadRecord, b: ThreadRecord): number => (a.snoozed?.until ?? 0) - (b.snoozed?.until ?? 0) || (b.tidied?.at ?? 0) - (a.tidied?.at ?? 0);

/** Why the engine or the operator tidied [thread] away, as its row says. */
export function tidiedWhy(thread: ThreadRecord): string {
  const { why, days, request } = thread.tidied ?? {};
  if (why === "merged") return request?.number ? l10n.shelf.merged(`${request.saysMergeRequest ? "!" : "#"}${request.number}`) : l10n.shelf.mergedBare;
  return why === "quiet" && days ? l10n.shelf.quiet(days) : l10n.shelf.asked;
}
