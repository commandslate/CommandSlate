// One task given to several agents at once (try1): each attempt is an
// ordinary thread whose record holds the task's attemptGroup, until one is
// kept. What is here is pure, so the rules are read apart from React: which
// threads are a task's attempts, when a task is ready to compare, and what
// sets one attempt apart from the others.
import type { CiState, InsightsThread, ThreadListRow, ThreadRecord } from "../../../engine/wire.ts";
import type { FileChange } from "../../source-control/diffSummary.ts";

/** The most models one task is tried on. */
export const MAX_ATTEMPTS = 4;

/** A fresh id for a task's attempts; the engine keeps it as it is given. */
export const newAttemptGroup = (): string => `ag-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

/** The open attempts of task [group], in the order they were started. */
export function attemptsOf(threads: readonly ThreadRecord[], group: string): ThreadRecord[] {
  return threads
    .filter((t) => t.attemptGroup === group && !t.archivedAt)
    .sort((a, b) => (a.createdAt ?? "").localeCompare(b.createdAt ?? "") || a.id.localeCompare(b.id));
}

/**
 * The thread [attempt]'s task was asked for in, which then shows the task as
 * its own; undefined for a task started from the idea box, and once that
 * thread is closed. A sub-thread or another task's attempt has no row of its
 * own to show it on, so neither counts.
 */
export function askedIn(threads: readonly ThreadRecord[], attempt: ThreadRecord): ThreadRecord | undefined {
  const root = attempt.attemptRoot ? threads.find((t) => t.id === attempt.attemptRoot) : undefined;
  return root && !root.archivedAt && !root.parentId && !root.attemptGroup ? root : undefined;
}

/** The tasks [thread]'s tabs show: the ones asked for in it, each with two or more open attempts, else the one it is an attempt of. */
export function tasksOf(threads: readonly ThreadRecord[], thread: ThreadRecord): { root?: ThreadRecord; tasks: ThreadRecord[][] } {
  const root = thread.attemptGroup ? askedIn(threads, thread) : thread;
  const groups = root ? threads.flatMap((t) => (t.attemptGroup && askedIn(threads, t)?.id === root.id ? [t.attemptGroup] : [])) : [thread.attemptGroup!];
  const tasks = [...new Set(groups)].map((group) => attemptsOf(threads, group)).filter((task) => task.length > 1);
  return { root, tasks: tasks.sort((a, b) => (a[0]!.createdAt ?? "").localeCompare(b[0]!.createdAt ?? "")) };
}

/** Where an attempt stands, as the compare view says it. */
export type AttemptStanding = "working" | "needsYou" | "finished" | "stopped";

/** [row]'s standing; a thread the engine has not listed yet is starting, so working. */
export function standingOf(thread: ThreadRecord, row: ThreadListRow | undefined): AttemptStanding {
  if (!row) return "working";
  if (thread.needsYou || row.waitingOnYou || row.questions > 0) return "needsYou";
  if (row.working) return "working";
  return thread.finished !== undefined ? "finished" : "stopped";
}

/** Whether every attempt has stopped working, so the task can be weighed. */
export const settled = (standings: readonly AttemptStanding[]): boolean => standings.length > 0 && standings.every((s) => s !== "working");

/**
 * The tasks that have just become ready to compare: a task of two or more
 * open attempts among [threads] that had one working in [before] and has
 * none working in [after]. A task not seen working before (the list's first
 * read, a window opened late) is never announced.
 */
export function newlyReady(threads: readonly ThreadRecord[], before: readonly ThreadListRow[], after: readonly ThreadListRow[]): string[] {
  const working = (rows: readonly ThreadListRow[]) => new Set(rows.filter((r) => r.working).map((r) => r.id));
  const listed = new Set(after.map((r) => r.id));
  const [was, now] = [working(before), working(after)];
  const groups = [...new Set(threads.flatMap((t) => (t.attemptGroup && !t.archivedAt ? [t.attemptGroup] : [])))];
  return groups.filter((group) => {
    const ids = attemptsOf(threads, group).map((t) => t.id);
    return ids.length > 1 && ids.some((id) => was.has(id)) && ids.every((id) => listed.has(id) && !now.has(id));
  });
}

/** What the compare view knows of one attempt. */
export type AttemptFacts = {
  thread: ThreadRecord;
  standing: AttemptStanding;
  provider: string;
  model?: string;
  /** Lines its commits add and remove since its base, summed over its repos. */
  added: number;
  deleted: number;
  /** Commits not on its base yet. */
  ahead: number;
  /** Files changed and not committed. */
  uncommitted: number;
  /** Its checks' worst state; absent with no CI read or none configured. */
  ci?: CiState;
  /** What it cost, where the harness reported one. */
  costUsd?: number;
  tokens?: number;
  /** Every file it touched, committed or not; absent until read. */
  files?: FileChange[];
  /** What its agent said when it filed the work as done. */
  note?: string;
};

/** The compare view's facts for [thread] from the list's [row] and Insights' [usage]. */
export function factsOf(thread: ThreadRecord, row: ThreadListRow | undefined, usage: InsightsThread | undefined, files?: FileChange[]): AttemptFacts {
  const tokens = usage ? usage.inputTokens + usage.outputTokens + usage.cacheWriteTokens : undefined;
  return {
    thread,
    standing: standingOf(thread, row),
    provider: row?.model?.provider ?? thread.provider ?? "",
    model: row?.model?.model,
    added: row?.git?.added ?? 0,
    deleted: row?.git?.deleted ?? 0,
    ahead: row?.git?.ahead ?? 0,
    uncommitted: row?.git?.changed ?? 0,
    ci: row?.ci?.state,
    costUsd: usage?.costUsd ?? undefined,
    tokens: tokens || undefined,
    files,
    note: thread.finished || undefined,
  };
}

/** What sets an attempt apart from the others, each said once and only when it is not true of them all. */
export type Mark = "smallest" | "cheapest" | "checksPass" | "noChanges";

/**
 * Each attempt's marks among [all]: the smallest committed change and the
 * cheapest (only among two or more that differ, and cheapest only when every
 * attempt reports its cost), checks that pass where another's
 * do not, and no changes at all. The marks point out differences, so
 * nothing true of every attempt is marked.
 */
export function marksOf(all: readonly AttemptFacts[]): Map<string, Mark[]> {
  const out = new Map<string, Mark[]>(all.map((a) => [a.thread.id, []]));
  const mark = (a: AttemptFacts, m: Mark) => out.get(a.thread.id)!.push(m);
  const size = (a: AttemptFacts) => a.added + a.deleted;
  const changed = all.filter((a) => size(a) > 0 || a.uncommitted > 0);
  const least = <T>(items: readonly T[], of: (t: T) => number) => {
    const values = items.map(of);
    const min = Math.min(...values);
    return items.length > 1 && values.some((v) => v !== min) ? items.filter((_, i) => values[i] === min) : [];
  };
  // Lines are counted on commits: work left uncommitted has none to weigh, so it is never the smallest.
  for (const a of least(all.filter((a) => size(a) > 0), size)) mark(a, "smallest");
  // An agent that reports no price may have cost less than any that do, so cheapest needs every price.
  if (all.every((a) => a.costUsd !== undefined)) for (const a of least(all, (a) => a.costUsd!)) mark(a, "cheapest");
  if (all.some((a) => a.ci !== undefined && a.ci !== "passed")) for (const a of all.filter((a) => a.ci === "passed")) mark(a, "checksPass");
  if (changed.length > 0) for (const a of all.filter((a) => !changed.includes(a))) mark(a, "noChanges");
  return out;
}

/** How many of [all] touched each file, by path. */
export function fileReach(all: readonly AttemptFacts[]): Map<string, number> {
  const reach = new Map<string, number>();
  for (const a of all) for (const path of new Set((a.files ?? []).map((f) => f.path))) reach.set(path, (reach.get(path) ?? 0) + 1);
  return reach;
}
