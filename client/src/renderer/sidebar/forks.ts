// A fork's standing toward the thread it was forked from, for its row, its
// menu and the merge-back dialog. The fork's record names that thread and
// its title as they were; the thread list says whether it is still there
// and what it is called now.
import type { ThreadRecord } from "../../engine/wire.ts";

export type ForkState = {
  parentId: string;
  /** That thread's title now, or as it was when forked once it is gone. */
  parentTitle: string;
  /** The thread it came from has been deleted, so there is nowhere to merge back to. */
  parentGone: boolean;
  /** Its summary has been merged back at least once. */
  mergedBack: boolean;
};

/** Null for a thread that is not a fork. */
export function forkState(thread: ThreadRecord, threads: readonly ThreadRecord[]): ForkState | null {
  const from = thread.forkedFrom;
  if (!from) return null;
  const parent = threads.find((t) => t.id === from.threadId);
  return { parentId: from.threadId, parentTitle: parent?.title || from.title, parentGone: !parent, mergedBack: Boolean(thread.mergedBackAt) };
}

/**
 * Why Merge Back cannot go ahead yet, or null when it can: the thread is
 * gone, the fork's last reply is still being read (`summary` null), or
 * there is nothing written to post.
 */
export function mergeBackBlocked(fork: ForkState, summary: string | null): "parentGone" | "reading" | "empty" | null {
  if (fork.parentGone) return "parentGone";
  if (summary === null) return "reading";
  return summary.trim() === "" ? "empty" : null;
}
