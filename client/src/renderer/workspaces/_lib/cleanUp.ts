// What Clean up space offers for one space's worktrees: merged leftovers to
// archive (or delete), records whose folder is gone, and build output nothing
// is using. Only what loses no work is offered; a leftover still holding
// unmerged work is counted and left for the Worktrees dialog.
import type { WorktreeRow } from "../../../engine/wire.ts";

/** What a clean up does to one worktree. */
export type CleanAction = "archive" | "delete" | "forget" | "clear";

/** The groups, in the order the dialog lists them. */
export const CLEAN_GROUPS = ["tidy", "forget", "clear"] as const;
export type CleanGroup = (typeof CLEAN_GROUPS)[number];

export type CleanItem = {
  group: CleanGroup;
  action: CleanAction;
  row: WorktreeRow;
  /** What it frees, when the measure has it. */
  bytes?: number;
  /** Ticked when the dialog opens. A build changed within the day starts unticked: it is likely still being worked in. */
  ticked: boolean;
};

export type CleanPlan = {
  items: CleanItem[];
  /** Leftovers that hold work not merged, uncommitted, unpushed or only in their ignored files: never offered here. */
  held: number;
};

/** A build output changed this recently is offered unticked. */
export const RECENT_MS = 24 * 60 * 60_000;

/** A leftover whose branch is merged and which holds nothing a delete would lose. */
const merged = (row: WorktreeRow) => !row.kept && !row.missing && !row.stray && !row.preparing && row.branch !== undefined && !!row.merged && !row.dirty && !row.atRisk && (row.unpushed ?? 0) === 0;

/**
 * [rows]' plan: merged leftovers go (archived when [archives], wtm5, else
 * deleted); records of gone folders are forgotten; the build output of a
 * worktree nothing runs in is cleared when [clears] (wtm4), a thread's
 * included, unless the worktree itself goes. [sizes] and [builds] are the
 * measure's bytes by path; a build with none measured is not offered.
 */
export function cleanUpPlan(rows: WorktreeRow[], opts: { sizes?: Map<string, number>; builds?: Map<string, number>; archives: boolean; clears: boolean; now?: number }): CleanPlan {
  const now = opts.now ?? Date.now();
  const items: CleanItem[] = [];
  let held = 0;
  for (const row of rows) {
    if (row.primary) continue;
    if (row.missing) {
      if (!row.kept) items.push({ group: "forget", action: "forget", row, ticked: true });
      continue;
    }
    if (merged(row)) {
      items.push({ group: "tidy", action: opts.archives ? "archive" : "delete", row, bytes: opts.sizes?.get(row.path), ticked: true });
      continue;
    }
    if (!row.kept && !row.stray && !row.preparing) held++;
    const build = opts.builds?.get(row.path) ?? 0;
    if (opts.clears && build > 0 && !row.stray && !row.preparing && !row.live && !(row.running?.length ?? 0)) {
      const recent = row.changedAt !== undefined && now - row.changedAt < RECENT_MS && !row.merged;
      items.push({ group: "clear", action: "clear", row, bytes: build, ticked: !recent });
    }
  }
  const order = (i: CleanItem) => CLEAN_GROUPS.indexOf(i.group);
  // Within a group the biggest first, as that is what the operator is after.
  items.sort((a, b) => order(a) - order(b) || (b.bytes ?? 0) - (a.bytes ?? 0));
  return { items, held };
}

/** The key an item is ticked and tracked by: one worktree can be in one group only. */
export const itemKey = (item: CleanItem) => item.row.path;
