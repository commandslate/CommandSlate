// Words for what the engine's `threadList` says of a row: its status line,
// its diff count, and the git facts it leaves to the hover card.
import type { Teammate, ThreadListGit, ThreadListRow, ThreadListStatus, ThreadRecord, Watching } from "../../engine/wire.ts";
import { ago } from "../lib/ago.ts";
import { l10n } from "../l10n.ts";
import type { ThreadWork } from "../store.ts";

/** Whether a teammate waits on the operator: in its chat, or on its Home (a blocked thread, a refused trigger). */
export function mateWaits(mate: Pick<Teammate, "state" | "homeWaiting">): boolean {
  return mate.state === "needsYou" || (mate.homeWaiting ?? 0) > 0;
}

/** The one thing a row's last line says, as the engine picked it. */
export type RowStatus = ThreadListStatus & {
  /** watching: how many of the count are sub-agents and workflow runs. */
  agents?: number;
};

/** What waits on the operator: it wins a row's line over a watch and a turn. */
const waitsOnYou = (status: RowStatus | undefined) => status?.kind === "questions" || status?.kind === "waiting" || status?.kind === "needsYou";

/**
 * [row] as this client reads it: a thread whose agent watches background
 * work (watch1) is working, in the working group and counted with the
 * working. This engine says so itself; an older one sent the watch as a
 * `watching` status with working false and the thread among the recent.
 */
export function watchAsWorking(row: ThreadListRow): ThreadListRow {
  if (!row.watching || row.working || row.group === "archived") return row;
  return { ...row, working: true, group: "working" };
}

/**
 * The word a row shows for [status]: being ready to merge, behind its base
 * or conflicting with it is left to the hover card (and the menu's merge),
 * so the row says the time [workedMs] the thread has worked instead. Merged
 * stays on the row. While it [watching] (watch1), the row says what it
 * watches, unless something waits on the operator.
 */
export function rowWord(status: RowStatus | undefined, workedMs: number | undefined, watching?: Watching): RowStatus {
  const said = withWatch(status, watching);
  if (said && said.kind !== "ready" && said.kind !== "conflicts" && said.kind !== "behindBase") return said;
  return { kind: "worked", millis: workedMs ?? 0 };
}

/**
 * [status] with what the thread [watching] (watch1) put in its place, as a
 * `watching` word for its line, unless something waits on the operator. An
 * older engine's own watching status stands as it is.
 */
export function withWatch(status: RowStatus | undefined, watching?: Watching): RowStatus | undefined {
  if (!watching || waitsOnYou(status)) return status;
  return { kind: "watching", count: watching.count, ...(watching.agents ? { agents: watching.agents } : {}), text: watching.label, since: watching.since };
}

/** A thread's checkouts still on the engine's setup queue: waiting their turn, or installing. */
export type SetupState = "queued" | "running";

/** Where [thread]'s setup is: running while any checkout's is, else queued while any waits; undefined once all are done. */
export function setupState(thread: ThreadRecord): SetupState | undefined {
  const states = (thread.worktrees ?? []).map((w) => w.setupState);
  return states.includes("running") ? "running" : states.includes("queued") ? "queued" : undefined;
}

/** A send's wake, as the row shows it: waiting on the agent's start, or failed to go. */
export type RowWake = "waking" | "notSent";

/**
 * The colour a row's edge takes: what needs the operator first, then work
 * ready or merged. A running turn has the end's pulse instead, and so does a
 * watch (watch1): it is working, so it takes the working colour.
 */
export type RowTone = "needsYou" | "ready" | "merged";

export function rowTone(status: RowStatus, wake?: RowWake): RowTone | undefined {
  if (wake === "notSent" || waitsOnYou(status)) return "needsYou";
  return status.kind === "ready" || status.kind === "merged" ? status.kind : undefined;
}

/** What a thread watches, in the row's words as of [now]: "Watching · deploy log · 4m", or "2 agents working · 4m" once sub-agents are among it. */
export function watchingWords(watching: { count: number; agents?: number; label: string; since: number }, now: number): string {
  const { agents = 0, count } = watching;
  if (agents > 0) return l10n.rowStatusAgents(agents, count - agents, worked(Math.max(0, now - watching.since)));
  return l10n.rowStatusWatching(watching.label, watching.count, worked(Math.max(0, now - watching.since)));
}

/**
 * What the row's edge means, in words; the time it worked says itself. A
 * needsYou says the agent's [ownWords] by default, or the plain "Needs you"
 * where they are shown beside it. A watch's time runs to [now].
 */
export function rowSays(status: RowStatus, { ownWords = true, now = Date.now() } = {}): string | undefined {
  switch (status.kind) {
    case "questions":
      return l10n.rowStatusQuestions(status.count ?? 1);
    case "waiting":
      return l10n.rowStatusWaiting;
    case "needsYou":
      return ownWords ? status.text : l10n.rowStatusWaiting;
    case "watching":
      return watchingWords({ count: status.count ?? 1, agents: status.agents, label: status.text ?? "", since: status.since ?? now }, now);
    case "ready":
      return l10n.rowStatusReady;
    case "merged":
      return l10n.rowStatusMerged;
    default:
      return undefined;
  }
}

/** One other thread a row meets, as the engine's overlap radar says (olap1). */
export type ThreadOverlap = NonNullable<ThreadListGit["overlaps"]>[number];

/**
 * The marker a row shows for the threads it meets: conflict when merging
 * any of them would conflict, else overlap when they only change the same
 * files; undefined when it meets none (or the radar has not run).
 */
export type OverlapMark = { kind: "overlap" | "conflict"; count: number; first: string };

export function overlapMark(work: ThreadListGit | undefined): OverlapMark | undefined {
  const overlaps = work?.overlaps ?? [];
  if (overlaps.length === 0) return undefined;
  const conflicts = overlaps.filter((o) => o.kind === "conflict");
  const shown = conflicts.length > 0 ? conflicts : overlaps;
  return { kind: conflicts.length > 0 ? "conflict" : "overlap", count: shown.length, first: shown[0]!.threadId };
}

/** The marker's words: its tooltip and spoken name. */
export function overlapSays(mark: OverlapMark): string {
  return mark.kind === "conflict" ? l10n.overlap.markConflict(mark.count) : l10n.overlap.markOverlap(mark.count);
}

/** When the radar last looked, as of [now], so a stale answer reads as stale. */
export function overlapChecked(work: ThreadListGit | undefined, now: number): string | undefined {
  const at = work?.overlapsCheckedAt;
  if (at === undefined) return undefined;
  const short = ago(new Date(at).toISOString(), now);
  return short === l10n.issuesAgoNow ? l10n.overlap.checkedNow : l10n.overlap.checkedAt(l10n.rowAgo(short));
}

/** A line count for the row's diff: whole up to 9,999, then `26k`, then `3M`. Rounded down, so it never reads as more than it is. */
export function shortDiffCount(n: number): string {
  if (n < 10_000) return String(n);
  return n < 1_000_000 ? `${Math.floor(n / 1000)}k` : `${Math.floor(n / 1_000_000)}M`;
}

/** How long a thread has worked: "<1m", "42m", "3h 5m". */
export function worked(millis: number): string {
  const minutes = Math.floor(millis / 60_000);
  if (minutes < 1) return l10n.threadCardUnderAMinute;
  return minutes < 60 ? l10n.threadCardMinutes(minutes) : l10n.threadCardHoursMinutes(Math.floor(minutes / 60), minutes % 60);
}

/** A `worked` status's time as of [now]: what is banked, and the running turn's part. */
export function workedAt(status: RowStatus, now: number): number {
  return (status.millis ?? 0) + (status.since === undefined ? 0 : Math.max(0, now - status.since));
}

/**
 * A thread's git state as sentences, one per fact. The
 * hover card draws the line counts, commits ahead and conflicts itself, so
 * it leaves them out with [headline] and [conflict].
 */
export function gitFacts(work: ThreadWork | undefined, merged = false, { headline = true, conflict = true } = {}): string[] {
  const facts: string[] = [];
  if (work) {
    // Landed work is on the base already: a squash leaves the branch's lines and commits counted against it.
    const own = headline && !work.landed;
    if (own && (work.added > 0 || work.deleted > 0)) facts.push(l10n.rowLinesChanged(work.added, work.deleted));
    if (work.changed > 0) facts.push(l10n.rowUncommitted(work.changed));
    if (own && work.ahead > 0) facts.push(l10n.rowCommitsAhead(work.ahead));
    if (work.behind > 0) facts.push(l10n.rowCommitsBehind(work.behind));
    if (work.base && work.behindBase > 0) facts.push(l10n.rowBehindBase(work.behindBase, work.base));
    if (conflict && work.base && work.conflictFiles.length > 0) facts.push(l10n.rowConflictsWithBase(work.conflictFiles.length, work.base));
  }
  if (merged) facts.push(l10n.rowMerged);
  return facts;
}
