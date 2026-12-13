// What the strip over the composer says of an agent's background commands
// and monitors (bgw1, watch1), and the failures the operator dismissed. The
// engine folds and keeps them (`chat_work.rs`); this words what it sent.
import { useSyncExternalStore } from "react";

import type { ChatBackgroundWork } from "../../../engine/wire.ts";
import { l10n } from "../../l10n.ts";
import { worked } from "../../sidebar/rowStatus.ts";

/** One line for [work] as of [now]: running with its time, or how it ended. */
export function workLine(work: ChatBackgroundWork, now: number): string {
  switch (work.status) {
    case "running":
      return l10n.watching.running(work.label, worked(Math.max(0, now - work.startedAt)));
    case "completed":
      return l10n.watching.finished(work.label, work.exitCode);
    case "failed":
      return l10n.watching.failed(work.label, work.exitCode);
    case "stopped":
      return l10n.watching.stopped(work.label);
  }
}

/** The key a dismissal is kept under: one thread's one run. */
const keyOf = (threadId: string, workId: string) => `${threadId}\n${workId}`;

/** What the strip shows: every entry but the failures the operator dismissed. */
export function shownWork(work: ChatBackgroundWork[], threadId: string | undefined, dismissed: ReadonlySet<string>): ChatBackgroundWork[] {
  if (!threadId) return work;
  return work.filter((w) => w.status !== "failed" || !dismissed.has(keyOf(threadId, w.id)));
}

const STORAGE_KEY = "cs.dismissedWatches";
/** The most dismissals kept; the oldest go first, long after their failures left the engine's list. */
const KEPT = 200;

let dismissed: Set<string> | null = null;
const listeners = new Set<() => void>();

function load(): Set<string> {
  if (dismissed) return dismissed;
  try {
    const raw: unknown = JSON.parse(globalThis.localStorage?.getItem(STORAGE_KEY) ?? "[]");
    dismissed = new Set(Array.isArray(raw) ? raw.filter((k): k is string => typeof k === "string") : []);
  } catch {
    dismissed = new Set();
  }
  return dismissed;
}

/** A failure stays over the composer until the operator dismisses it here. */
export function dismissWork(threadId: string, workId: string): void {
  const next = new Set(load());
  next.add(keyOf(threadId, workId));
  dismissed = new Set([...next].slice(-KEPT));
  try {
    globalThis.localStorage?.setItem(STORAGE_KEY, JSON.stringify([...dismissed]));
  } catch {
    // Kept for this window only.
  }
  for (const heard of listeners) heard();
}

export function useDismissedWork(): ReadonlySet<string> {
  return useSyncExternalStore(
    (heard) => {
      listeners.add(heard);
      return () => listeners.delete(heard);
    },
    load,
  );
}
