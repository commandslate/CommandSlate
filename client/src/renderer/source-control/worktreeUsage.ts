// How many worktrees the open space's repos have and the disk they take
// (the engine's `worktreeUsage`, wtm3), for the sidebar's Worktrees badge and
// the bottom bar. One read is shared by every reader, and it is only kept
// up while one is mounted and the window is shown. Nothing here deletes.
import { useEffect, useSyncExternalStore } from "react";

import type { WorktreeUsageReply } from "../../engine/wire.ts";
import { ask, getState, subscribeStore, useStore } from "../store.ts";

/** A measure walks every worktree's files, so it is read again only this often, or when one is cut or deleted. */
export const POLL_MINUTES = 5;

export type WorktreeUsage = {
  workspaceDir: string;
  count: number;
  bytes: number;
  /** Unix milliseconds. */
  measuredAt: number;
  /** Each worktree's own size, by path. */
  sizes: Map<string, number>;
  /** Of that, each worktree's build output (what Clear build output frees), by path; absent where git could not list it. */
  buildSizes: Map<string, number>;
};

let value: WorktreeUsage | null = null;
let readers = 0;
let timer: number | undefined;
/** The read in flight, so asks while it runs share it; `again` when one came in for a newer measure. */
let reading: Promise<void> | null = null;
let again = false;
const listeners = new Set<() => void>();

const publish = (next: WorktreeUsage | null) => {
  value = next;
  for (const l of listeners) l();
};

/** [reply] for [workspaceDir] as the client names it (the engine may spell the folder its own way). */
export const usageOf = (workspaceDir: string, reply: WorktreeUsageReply): WorktreeUsage => ({
  workspaceDir,
  count: reply.count,
  bytes: reply.bytes,
  measuredAt: reply.measuredAt,
  sizes: new Map(reply.worktrees.map((w) => [w.path, w.bytes])),
  buildSizes: new Map(reply.worktrees.flatMap((w) => (w.buildBytes === undefined ? [] : [[w.path, w.buildBytes] as const]))),
});

/** [workspaceDir]'s measure once, any space's, kept or (with [fresh]) walked now; null on an engine without wtm3 or when the read fails. Not shared with the open space's. */
export async function readWorktreeUsage(workspaceDir: string, fresh = false): Promise<WorktreeUsage | null> {
  if (!served()) return null;
  try {
    return usageOf(workspaceDir, await ask({ type: "worktreeUsage", workspaceDir, ...(fresh ? { fresh } : {}) }, "worktreeUsage"));
  } catch {
    return null;
  }
}

const served = () => {
  const s = getState();
  return s.status?.state === "ready" && s.status.capabilities?.includes("wtm3") === true;
};

/**
 * Reads the measure again. With [fresh] the engine walks the worktrees now
 * rather than give its kept measure; it drops that by itself once a worktree
 * is cut, moved or deleted.
 */
export function refreshWorktreeUsage(fresh = false): Promise<void> {
  if (reading) {
    again = true;
    return reading;
  }
  const workspaceDir = getState().workspaceDir;
  if (!workspaceDir || !served()) {
    publish(null);
    return Promise.resolve();
  }
  reading = (async () => {
    try {
      const reply = await ask({ type: "worktreeUsage", workspaceDir, ...(fresh ? { fresh } : {}) }, "worktreeUsage");
      // A space switched away from while it was measured is not shown for the new one.
      if (getState().workspaceDir === workspaceDir) publish(usageOf(workspaceDir, reply));
    } catch {
      if (getState().workspaceDir === workspaceDir) publish(null);
    } finally {
      reading = null;
    }
    if (again) {
      again = false;
      await refreshWorktreeUsage();
    }
  })();
  return reading;
}

const start = () => {
  if (timer !== undefined || document.hidden) return;
  void refreshWorktreeUsage();
  timer = window.setInterval(() => void refreshWorktreeUsage(), POLL_MINUTES * 60_000);
};
const stop = () => {
  window.clearInterval(timer);
  timer = undefined;
};
const visibility = () => (document.hidden ? stop() : start());

// The space changing, the engine coming up with wtm3, or a thread starting or
// going (each can cut or free a worktree) is read again at once.
const watched = () => {
  const s = getState();
  return { space: s.workspaceDir ?? "", key: [s.workspaceDir ?? "", served(), s.threads.length].join("\n") };
};
let seen = watched();
subscribeStore(() => {
  if (readers === 0) return;
  const now = watched();
  if (now.key === seen.key) return;
  const spaceChanged = now.space !== seen.space;
  seen = now;
  if (spaceChanged) publish(null);
  void refreshWorktreeUsage();
});

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** The open space's worktree count and size, or null before the first measure (or on an engine without wtm3). */
export function useWorktreeUsage(): WorktreeUsage | null {
  const workspaceDir = useStore((s) => s.workspaceDir);
  useEffect(() => {
    if (readers++ === 0) {
      seen = watched();
      document.addEventListener("visibilitychange", visibility);
      start();
    }
    return () => {
      if (--readers > 0) return;
      stop();
      document.removeEventListener("visibilitychange", visibility);
    };
  }, []);
  const current = useSyncExternalStore(subscribe, () => value);
  return current && current.workspaceDir === workspaceDir ? current : null;
}
