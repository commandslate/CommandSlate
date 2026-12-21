// The order the open space draws its rows in, and the filters that narrow
// them. Pure, so the list's rules are tested apart from React.
import type { Teammate, ThreadRecord } from "../../engine/wire.ts";
import { askedIn } from "../attempts/_lib/attempts.ts";
import { mateWaits } from "./rowStatus.ts";
import { nestThreads } from "./threadGroups.ts";

/** Where a thread stands, by its light. */
export type ThreadState = "needsYou" | "working" | "recent";

/**
 * A sub-thread under its parent's row, with its own sub-threads under it,
 * at any depth. An open parent's are open and an archived one's archived:
 * one archived alone goes to the Archive (nestThreads).
 */
export type SubNode = { thread: ThreadRecord; state: ThreadState; subs: SubNode[] };

/** A parent's roll-up: its open sub-threads at every depth, how many work and how many wait on the operator. */
export type Rollup = { total: number; working: number; needsYou: number };

/**
 * One row of a space's section: a teammate, or a top-level thread with its
 * sub-threads under it and their roll-up. `by` names the teammate that
 * started the thread, under whose row it is drawn whatever the filter.
 */
export type SpaceRow = { kind: "teammate"; mate: Teammate } | (AttemptRow & {
      attempts?: AttemptRow[];
      /** On the thread that asked for them (try1), every open attempt of its tasks: they have no row of their own, and the roll-up counts them. */
      asked?: AttemptRow[];
    });

/**
 * A top-level thread row. As a task's lead (try1), its `attempts` are every
 * open attempt of the task, itself among them, each with its own state and
 * sub-threads; the lead's state and roll-up are then the whole task's, and
 * its own subs are empty, for each attempt keeps its own.
 */
export type AttemptRow = { kind: "thread"; thread: ThreadRecord; state: ThreadState; subs: SubNode[]; rollup: Rollup; by?: string };

export const rowId = (row: SpaceRow): string => (row.kind === "teammate" ? row.mate.id : row.thread.id);

/**
 * Every thread a thread row draws, in the order drawn: itself and every
 * sub-thread under it. A task's attempts are left out: its one row shows no
 * mark, so a Shift range over it must not take them to be closed.
 */
export const rowThreadIds = (row: MateThread): string[] => [
  ...(row.attempts ? [] : [row.thread.id]),
  ...[...(row.attempts ?? row.asked ?? []), row].flatMap((a) => flatSubs(a.subs).map((t) => t.id)),
];

/** The threads a row stands for apart from sub-threads: itself, or a task's attempts, and the attempts asked for in it. */
export const rowUnits = (row: MateThread): AttemptRow[] => [...(row.attempts ?? [row]), ...(row.asked ?? [])];

/**
 * [rows] (sorted) with each task's open attempts (try1) folded into one row
 * where the first of them stood: the task's state is the loudest of its
 * attempts' (needs you, then working), and its roll-up counts every attempt
 * past the one its state stands for, with their sub-threads, so a task
 * counts in the list, its waits and the "show more" cap as one row that
 * holds every attempt's news. The attempts keep the order they were started
 * in. A task with one attempt left open is drawn as an ordinary row. A task
 * asked for in a thread that has a row here goes into that row (`asked`).
 */
export function foldAttempts(rows: MateThread[]): MateThread[] {
  const tasks = new Map<string, MateThread[]>();
  for (const row of rows) {
    const group = row.thread.attemptGroup;
    if (group) tasks.set(group, [...(tasks.get(group) ?? []), row]);
  }
  const folded = rows.flatMap((row): MateThread[] => {
    const task = row.thread.attemptGroup ? (tasks.get(row.thread.attemptGroup) ?? []) : [];
    if (task.length < 2) return [row];
    if (task[0] !== row) return [];
    const attempts = [...task].sort((a, b) => (a.thread.createdAt ?? "").localeCompare(b.thread.createdAt ?? "") || a.thread.id.localeCompare(b.thread.id));
    const many = (state: ThreadState) => attempts.filter((a) => a.state === state).length;
    const state: ThreadState = many("needsYou") > 0 ? "needsYou" : many("working") > 0 ? "working" : "recent";
    const sum = (pick: (r: Rollup) => number) => attempts.reduce((n, a) => n + pick(a.rollup), 0);
    const rollup: Rollup = {
      total: sum((r) => r.total) + attempts.length - 1,
      working: sum((r) => r.working) + many("working") - Number(state === "working"),
      needsYou: sum((r) => r.needsYou) + many("needsYou") - Number(state === "needsYou"),
    };
    return [{ ...row, state, subs: [], rollup, attempts: attempts.map(({ attempts: _, ...a }) => a) }];
  });
  const threads = rows.map((row) => row.thread);
  const rootOf = (row: MateThread) => (row.attempts ? askedIn(threads, row.thread)?.id : undefined);
  const byRoot = new Map<string, MateThread[]>();
  for (const task of folded) {
    const root = rootOf(task);
    if (root) byRoot.set(root, [...(byRoot.get(root) ?? []), task]);
  }
  // The one row stands where the first of the thread and its tasks stood.
  const placed = new Set<string>();
  return folded.flatMap((row): MateThread[] => {
    const id = rootOf(row) ?? row.thread.id;
    const tasks = byRoot.get(id);
    if (!tasks) return [row];
    if (placed.has(id)) return [];
    placed.add(id);
    const root = folded.find((r) => r.thread.id === id)!;
    const sum = (pick: (r: MateThread) => number) => tasks.reduce((n, task) => n + pick(task), 0);
    const rollup: Rollup = {
      total: root.rollup.total + sum((r) => r.rollup.total + 1),
      working: root.rollup.working + sum((r) => r.rollup.working + Number(r.state === "working")),
      needsYou: root.rollup.needsYou + sum((r) => r.rollup.needsYou + Number(r.state === "needsYou")),
    };
    return [{ ...root, rollup, asked: tasks.flatMap((task) => task.attempts!) }];
  });
}

const RANK: Record<ThreadState, number> = { needsYou: 0, working: 1, recent: 2 };
const when = (t: ThreadRecord) => t.lastActiveAt ?? t.createdAt ?? "";

/** [subs]' roll-up: every sub-thread under them, at any depth. */
export function rollupOf(subs: SubNode[]): Rollup {
  const out: Rollup = { total: 0, working: 0, needsYou: 0 };
  const visit = (node: SubNode) => {
    out.total++;
    if (node.state === "working") out.working++;
    if (node.state === "needsYou") out.needsYou++;
    node.subs.forEach(visit);
  };
  subs.forEach(visit);
  return out;
}

/** Whether a thread row, or any sub-thread under it, waits on the operator. */
export const waits = (row: SpaceRow): boolean => row.kind === "thread" && (row.state === "needsYou" || row.rollup.needsYou > 0);

/** How many things wait on the operator in a thread row: itself and its sub-threads at every depth. */
export const waitingCount = (row: SpaceRow): number => (row.kind === "thread" ? Number(row.state === "needsYou") + row.rollup.needsYou : 0);

/** [subs] cut down to the sub-threads that wait on the operator and the ones that lead to them. */
export function waitingOnly(subs: SubNode[]): SubNode[] {
  return subs.flatMap((node) => {
    const under = waitingOnly(node.subs);
    return node.state === "needsYou" || under.length > 0 ? [{ ...node, subs: under }] : [];
  });
}

/** Every sub-thread in [subs], at any depth, in the order drawn. */
export const flatSubs = (subs: SubNode[]): ThreadRecord[] => subs.flatMap((node) => [node.thread, ...flatSubs(node.subs)]);

/**
 * A space's rows: its teammates first, as the engine lists them, then its
 * open top-level threads: those on a turn on top, pinned or not, then the
 * pinned ones, then by state (needs you, the rest), newest first within
 * each; a thread with a sub-thread
 * that needs the operator ranks as needing them. Archived threads are left
 * to the Archive, a sub-thread archived alone too; an open one rides under
 * its parent at any depth (nestThreads). A thread one of the teammates started
 * carries its id as `by`, unless it is pinned: a pin keeps it in the list.
 */
export function spaceRows(threads: ThreadRecord[], team: Teammate[], stateOf: (thread: ThreadRecord) => ThreadState): SpaceRow[] {
  const mates = new Set(team.map((m) => m.id));
  const byOf = (thread: ThreadRecord) => (!thread.pinned && thread.fromTeammate && mates.has(thread.fromTeammate.id) ? { by: thread.fromTeammate.id } : {});
  const { top, subThreads } = nestThreads(threads);
  const node = (thread: ThreadRecord): SubNode => ({ thread, state: stateOf(thread), subs: (subThreads.get(thread.id) ?? []).map(node) });
  const rows = top
    .filter((thread) => !thread.archivedAt)
    .map((thread) => {
      const subs = (subThreads.get(thread.id) ?? []).map(node);
      return { kind: "thread" as const, thread, state: stateOf(thread), subs, rollup: rollupOf(subs), ...byOf(thread) };
    });
  const rank = (row: (typeof rows)[number]) => (waits(row) ? RANK.needsYou : RANK[row.state]);
  // A thread on a turn goes over even the pinned ones, so what is running is always at the top.
  const tier = (row: (typeof rows)[number]) => (row.state === "working" ? 0 : row.thread.pinned ? 1 : 2);
  rows.sort((a, b) => tier(a) - tier(b) || rank(a) - rank(b) || when(b.thread).localeCompare(when(a.thread)));
  return [...team.map((mate) => ({ kind: "teammate" as const, mate })), ...foldAttempts(rows)];
}

/**
 * The top-level threads among [rows] that Close idle threads… offers: each
 * with its whole subtree idle (no turn running, no live session at work,
 * nothing waiting on the operator), none of it pinned and none of it the
 * thread [current] on screen. Sub-threads are never listed apart: they close
 * with their parent (deleteThread takes every depth), and an idle one under a
 * parent still at work stays, for the parent may still merge it. Archived
 * rows are already left out by spaceRows. With [by], only the threads that
 * teammate started, the ones drawn under its row.
 */
export function idleThreads(rows: SpaceRow[], scope: { current?: string; by?: string } = {}): ThreadRecord[] {
  const quiet = (thread: ThreadRecord, state: ThreadState) => state === "recent" && !thread.pinned && thread.id !== scope.current;
  const allQuiet = (subs: SubNode[]): boolean => subs.every((node) => quiet(node.thread, node.state) && allQuiet(node.subs));
  // A task's attempts (try1) are weighed one by one, as the rows they are.
  return rows.flatMap((row) =>
    row.kind !== "thread"
      ? []
      : rowUnits(row).flatMap((unit) =>
          (scope.by === undefined || unit.by === scope.by) && quiet(unit.thread, unit.state) && allQuiet(unit.subs) ? [unit.thread] : [],
        ),
  );
}

/** What [passes] narrows a space's rows to; "all" keeps every thread of the space's own. */
export type SpaceFilter = "all" | "needsYou" | "working" | "pinned";

/**
 * Whether [row] passes [filter]. The filter narrows the thread list only:
 * teammates stand above it, always drawn, so none passes and none is counted,
 * and a teammate's thread is only ever drawn under the teammate, whatever the
 * filter, so it is never listed here either. A row with a sub-thread that needs the operator
 * passes every filter, so what needs them is never filtered away.
 */
export function passes(row: SpaceRow, filter: SpaceFilter): boolean {
  if (row.kind === "teammate" || row.by) return false;
  switch (filter) {
    case "all":
      return true;
    case "needsYou":
      return waits(row);
    case "pinned":
      return !!row.thread.pinned || row.rollup.needsYou > 0;
    default:
      return row.state === filter || row.rollup.needsYou > 0;
  }
}

/** A thread row a teammate started. */
export type MateThread = Extract<SpaceRow, { kind: "thread" }>;

/** Each teammate's threads among [rows], in the list's order. */
export function threadsByMate(rows: SpaceRow[]): Map<string, MateThread[]> {
  const out = new Map<string, MateThread[]>();
  for (const row of rows) if (row.kind === "thread" && row.by) out.set(row.by, [...(out.get(row.by) ?? []), row]);
  return out;
}

/**
 * Which of a teammate's [rows] show under it: the first [cap], then any
 * past it that waits on the operator. The cap counts top-level threads
 * only; each brings its whole subtree. Folded, only the waiting ones show.
 */
export function mateShown(rows: MateThread[], cap: number, folded = false): { shown: MateThread[]; more: number } {
  const shown = rows.filter((row, at) => (!folded && at < cap) || waits(row));
  return { shown, more: folded ? 0 : rows.length - shown.length };
}

/** How many of a space's top-level threads show under its head until its list is opened out. */
export const SPACE_THREADS_SHOWN = 5;

/**
 * Which of a space's thread [rows] show under its head: the first [cap] in
 * the list's order, then any past it that is pinned, waits on the operator
 * (or has a sub-thread that does), is on a turn, or is [current], so the cap
 * never hides one of those. Each brings its whole subtree.
 */
export function spaceShown(rows: MateThread[], cap: number, current?: string): { shown: MateThread[]; more: number } {
  const shown = rows.filter((row, at) => at < cap || row.thread.pinned || waits(row) || row.state === "working" || row.rollup.working > 0 || rowUnits(row).some((a) => a.thread.id === current));
  return { shown, more: rows.length - shown.length };
}

/**
 * [spaces] in the operator's dragged [order] (folders); one not in it, a space
 * added since, keeps its place from [spaces] after the ordered ones.
 */
export function spacesInOrder<T extends { workspaceDir: string }>(spaces: readonly T[], order: readonly string[]): T[] {
  const at = (s: T) => {
    const i = order.indexOf(s.workspaceDir);
    return i < 0 ? order.length : i;
  };
  return [...spaces].sort((a, b) => at(a) - at(b));
}

/**
 * How many things wait on the operator in a space, as its head counts them:
 * each teammate that waits, and each thread and sub-thread that does, on its own.
 */
export const spaceWaitCount = (rows: SpaceRow[]): number =>
  rows.reduce((n, row) => n + (row.kind === "teammate" ? Number(mateWaits(row.mate)) : waitingCount(row)), 0);

/**
 * The space in focus ("Only this space"), as the list holds it: the kept
 * [focus] while it is still among [dirs] and there is another space to hide.
 * A focused space removed, or a list down to one space, ends space focus.
 */
export function focusOf(focus: string | null, dirs: readonly string[]): string | null {
  return focus !== null && dirs.length > 1 && dirs.includes(focus) ? focus : null;
}

/**
 * [spaces] split by space focus: with [focus], only that space is shown and
 * every other is hidden in the fold under the Archive, in the list's order;
 * without, every space is shown.
 */
export function splitByFocus<T extends { workspaceDir: string }>(spaces: readonly T[], focus: string | null): { shown: T[]; hidden: T[] } {
  if (focus === null) return { shown: [...spaces], hidden: [] };
  return { shown: spaces.filter((s) => s.workspaceDir === focus), hidden: spaces.filter((s) => s.workspaceDir !== focus) };
}

/**
 * Where space focus goes when the space on screen changes to [onScreen]: it
 * follows to a hidden space opened from elsewhere (the palette, a new space,
 * a notice), so the space on screen is never the one hidden; otherwise it holds.
 */
export function focusFollowing(focus: string | null, onScreen: string | undefined, dirs: readonly string[]): string | null {
  return focus !== null && onScreen !== undefined && onScreen !== focus && dirs.includes(onScreen) ? onScreen : focus;
}

/** The space [step] places from [focus] in [dirs], wrapping at either end; null when [focus] is not there. */
export function focusStepped(focus: string, dirs: readonly string[], step: 1 | -1): string | null {
  const at = dirs.indexOf(focus);
  return at < 0 ? null : dirs[(at + step + dirs.length) % dirs.length]!;
}

/** [ids] with [moved] let go just before [target], or just after it when [after]. */
export function reordered(ids: readonly string[], moved: string, target: string, after: boolean): string[] {
  if (moved === target || !ids.includes(moved) || !ids.includes(target)) return [...ids];
  const rest = ids.filter((id) => id !== moved);
  const at = rest.indexOf(target) + (after ? 1 : 0);
  return [...rest.slice(0, at), moved, ...rest.slice(at)];
}
