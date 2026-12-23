// The operator's own groups of threads in a space's list (tgrp1): how a
// space's thread rows split between the new and pinned ones, each group in the
// operator's order and the ungrouped rest. Pure, so the rules are tested
// apart from React. With no group, nothing here applies and the list is
// drawn exactly as before.
import type { ThreadGroup } from "../../engine/wire.ts";
import { reordered, waitingCount, type MateThread } from "./spaceList.ts";
import { isNewThread } from "./threadGroups.ts";

/** One group as the list draws it: its rows in the list's order, and what of them works or waits. */
export type GroupSection = {
  group: ThreadGroup;
  rows: MateThread[];
  /** Its threads and their sub-threads on a turn. */
  working: number;
  /** Its threads and their sub-threads waiting on the operator. */
  waiting: number;
};

/** A space's thread rows with groups: new and pinned ones first, then each group, then the ungrouped rest. */
export type GroupedRows = { lead: MateThread[]; groups: GroupSection[]; rest: MateThread[] };

/** The group [threadId] is in among [groups], if any; the first one holding it wins. */
export function groupOf(groups: readonly ThreadGroup[], threadId: string): ThreadGroup | undefined {
  return groups.find((g) => g.threadIds.includes(threadId));
}

/**
 * [rows] (a space's own top-level thread rows, in the list's order; a
 * teammate's are never among them, so they are never grouped) laid out with
 * [groups]: the ungrouped new and pinned rows stay on top, then each group with its
 * rows in the list's order, then the ungrouped rest. Sub-threads ride under their row, so they go with it.
 * A group id naming no row here is drawn empty. None for no groups: the list
 * is drawn as it always was.
 */
export function groupedRows(rows: readonly MateThread[], groups: readonly ThreadGroup[]): GroupedRows | null {
  if (groups.length === 0) return null;
  const home = new Map<string, string>();
  for (const group of groups) for (const id of group.threadIds) if (!home.has(id)) home.set(id, group.id);
  const sections = groups.map((group) => {
    const inIt = rows.filter((row) => home.get(row.thread.id) === group.id);
    return {
      group,
      rows: inIt,
      working: inIt.reduce((n, row) => n + Number(row.state === "working") + row.rollup.working, 0),
      waiting: inIt.reduce((n, row) => n + waitingCount(row), 0),
    };
  });
  const loose = rows.filter((row) => !home.has(row.thread.id));
  const leads = (row: MateThread) => !!row.thread.pinned || isNewThread(row.thread);
  return { lead: loose.filter(leads), groups: sections, rest: loose.filter((row) => !leads(row)) };
}

/** Where group [moved] lands in [groups]' order when let go before [target], or after it when [after]; none when it would not move. */
export function groupDropIndex(groups: readonly ThreadGroup[], moved: string, target: string, after: boolean): number | null {
  const ids = groups.map((g) => g.id);
  const next = reordered(ids, moved, target, after);
  if (next.every((id, i) => id === ids[i])) return null;
  return next.indexOf(moved);
}

/** Where group [id] goes on Move up ([delta] -1) or Move down (+1); none past either end. */
export function groupStep(groups: readonly ThreadGroup[], id: string, delta: -1 | 1): number | null {
  const at = groups.findIndex((g) => g.id === id);
  const to = at + delta;
  return at < 0 || to < 0 || to >= groups.length ? null : to;
}

/** Whether a dragged thread [threadId] let go on group [groupId] would change anything: it is not already in it. */
export const movesInto = (groups: readonly ThreadGroup[], threadId: string, groupId: string): boolean => groupOf(groups, threadId)?.id !== groupId;
