// What the Background tasks tab says of a task, and the finished ones the
// operator cleared from it. The engine keeps every task a chat ran
// (`backgroundTasks`); clearing only hides one here, in this window's storage.
import { useSyncExternalStore } from "react";

import type { ChatBackgroundWork } from "../../../engine/wire.ts";
import { duration } from "../../lib/time.ts";

export const isRunning = (task: ChatBackgroundWork): boolean => task.status === "running";

/** How long [task] has run as of [now], or ran: "25s", "1m 31s". */
export function taskTime(task: ChatBackgroundWork, now: number): string {
  const until = isRunning(task) ? now : (task.endedAt ?? task.startedAt);
  return duration(Math.max(0, until - task.startedAt));
}

/** The running ones oldest first, as they started; the finished newest first. */
export function splitTasks(tasks: readonly ChatBackgroundWork[], cleared: ReadonlySet<string>, threadId: string | undefined): { running: ChatBackgroundWork[]; finished: ChatBackgroundWork[] } {
  const running: ChatBackgroundWork[] = [];
  const finished: ChatBackgroundWork[] = [];
  for (const task of tasks) {
    if (isRunning(task)) running.push(task);
    else if (!threadId || !cleared.has(keyOf(threadId, task.id))) finished.push(task);
  }
  finished.sort((a, b) => (b.endedAt ?? b.startedAt) - (a.endedAt ?? a.startedAt));
  return { running, finished };
}

/** The key a cleared task is kept under: one thread's one task. */
const keyOf = (threadId: string, taskId: string) => `${threadId}\n${taskId}`;

const STORAGE_KEY = "cs.clearedBackgroundTasks";
/** The most kept; the oldest go first, long after the engine dropped their tasks. */
const KEPT = 400;

let cleared: Set<string> | null = null;
const listeners = new Set<() => void>();

function load(): Set<string> {
  if (cleared) return cleared;
  try {
    const raw: unknown = JSON.parse(globalThis.localStorage?.getItem(STORAGE_KEY) ?? "[]");
    cleared = new Set(Array.isArray(raw) ? raw.filter((k): k is string => typeof k === "string") : []);
  } catch {
    cleared = new Set();
  }
  return cleared;
}

/** Takes the finished [tasks] off thread [threadId]'s list. */
export function clearTasks(threadId: string, tasks: readonly ChatBackgroundWork[]): void {
  const next = [...load(), ...tasks.filter((t) => !isRunning(t)).map((t) => keyOf(threadId, t.id))];
  cleared = new Set(next.slice(-KEPT));
  try {
    globalThis.localStorage?.setItem(STORAGE_KEY, JSON.stringify([...cleared]));
  } catch {
    // Kept for this window only.
  }
  for (const heard of listeners) heard();
}

export function useClearedTasks(): ReadonlySet<string> {
  return useSyncExternalStore(
    (heard) => {
      listeners.add(heard);
      return () => listeners.delete(heard);
    },
    load,
  );
}
