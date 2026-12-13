// The coordinator's sub-thread card: what each sub-thread's record, list row
// and recent chat say about it, read into one state, a ticker line, step
// pips and a heartbeat. The engine keeps the reports (`lastReport`, capped
// for the coordinator's agent) and the land check (`landCheck`); this only
// reads them. No store here, so it is tested on its own.
import type { ChatMessage, ChatTodo, ThreadListRow, ThreadRecord } from "../../../engine/wire.ts";
import type { DotState } from "../../ui/Dot.tsx";

/** Working, Needs approval, Waiting on coordinator, Done, Failed, Stopped. */
export type SubThreadState = "working" | "needsApproval" | "waitingOnCoordinator" | "done" | "failed" | "stopped";

/** With no event for this long, a working row reads "quiet". */
export const QUIET_AFTER_MS = 3 * 60_000;

/** What a sub-thread's recent chat says: its latest action, its plan, its last event, and whether its last turn failed. */
export type SubThreadActivity = { now?: string; plan?: ChatTodo[]; lastEventAt?: number; failed: boolean };

export const NO_ACTIVITY: SubThreadActivity = { failed: false };

/** What a report says of its outcome, from how it opens. */
export function reportVerdict(report: string | undefined): "done" | "blocked" | "failed" | undefined {
  const text = report?.trim();
  if (!text) return undefined;
  const lead = /^\W*(done|blocked|failed|failing|fail)\b/i.exec(text)?.[1]?.toLowerCase();
  if (lead === "done") return "done";
  if (lead === "blocked") return "blocked";
  if (lead) return "failed";
  const first = text.split("\n", 1)[0] ?? "";
  if (/\bblocked\b/i.test(first)) return "blocked";
  if (/\b(failed|failing)\b/i.test(first) && !/\b0 failed\b/i.test(first)) return "failed";
  return "done";
}

/**
 * The state the card shows, from the real thread state first (its turn,
 * what waits on the operator), then what its last report said.
 */
export function subThreadState(thread: ThreadRecord, row: ThreadListRow | undefined, activity: SubThreadActivity = NO_ACTIVITY): SubThreadState {
  if (row?.waitingOnYou || thread.needsYou) return "needsApproval";
  if (row?.working) return "working";
  if (thread.outcome === "merged") return "done";
  if (thread.outcome === "abandoned" || thread.archivedAt) return "stopped";
  if (activity.failed) return "failed";
  const verdict = reportVerdict(thread.lastReport ?? thread.report);
  // Its work conflicts with the coordinator's branch and it is not at work on it: not done yet.
  if (verdict === "done" && thread.coordinatorMerge?.state === "conflicted") return "waitingOnCoordinator";
  // Reported and not answered yet: the coordinator holds it, unless it is finished.
  if (thread.reportedAt) return verdict === "failed" ? "failed" : verdict === "done" ? "done" : "waitingOnCoordinator";
  if (verdict === "failed") return "failed";
  if (verdict === "done") return "done";
  return "stopped";
}

/** A state's traffic light. */
export function dotOf(state: SubThreadState): DotState {
  switch (state) {
    case "working":
      return "working";
    case "needsApproval":
    case "waitingOnCoordinator":
      return "waiting";
    case "done":
      return "done";
    case "failed":
      return "error";
    case "stopped":
      return "idle";
  }
}

/** Whether a state still has work in flight, which keeps the card pinned. */
export const isActive = (state: SubThreadState) => state === "working" || state === "needsApproval" || state === "waitingOnCoordinator";

/** How long a working row has gone without an event, when that is long enough to say; else undefined. */
export function quietFor(state: SubThreadState, lastEventAt: number | undefined, now: number): number | undefined {
  if (state !== "working" || lastEventAt === undefined) return undefined;
  const quiet = now - lastEventAt;
  return quiet >= QUIET_AFTER_MS ? quiet : undefined;
}

/** The first line of [text], trimmed, or undefined when it has none. */
const firstLine = (text: string | undefined) => text?.split("\n").map((l) => l.trim()).find(Boolean);

/** What a sub-thread's latest messages say it is doing, its plan, last event and failure. */
export function activityOf(messages: readonly ChatMessage[]): SubThreadActivity {
  let plan: ChatTodo[] | undefined;
  let now: string | undefined;
  let lastEventAt: number | undefined;
  for (const m of messages) {
    const at = Math.max(m.at, m.resolvedAt ?? 0);
    if (lastEventAt === undefined || at > lastEventAt) lastEventAt = at;
    if (m.plan) plan = m.plan;
  }
  for (let i = messages.length - 1; i >= 0 && now === undefined; i--) {
    const m = messages[i]!;
    if (m.kind === "tool" || m.kind === "assistant") now = firstLine(m.text);
  }
  const doing = plan?.find((t) => t.status === "inProgress");
  if (doing && (now === undefined || messages[messages.length - 1]?.kind !== "tool")) now = doing.activeForm ?? doing.text;
  const last = messages[messages.length - 1];
  const failed = last?.kind === "error" && !last.cancelled;
  return { now, plan, lastEventAt, failed };
}

/** A relay from a thread, as `slatectl thread send` words it: the sender's id and title, and what it said. */
export function relayFrom(text: string): { id: string; title: string; body: string } | null {
  const m = /^\[Message from thread "(.*?)" \((t-[0-9a-z]+)\)\]\s*/s.exec(text);
  return m ? { title: m[1]!, id: m[2]!, body: text.slice(m[0].length) } : null;
}

/** The sub-threads of [coordinatorId], in the order they were started. */
export function subThreadsOf(threads: readonly ThreadRecord[], coordinatorId: string): ThreadRecord[] {
  return threads
    .filter((t) => t.parentId === coordinatorId)
    .sort((a, b) => (a.createdAt ?? "").localeCompare(b.createdAt ?? ""));
}

/** The repos' branch a row names: the first worktree's, as one coordinator's sub-threads mostly share one repo. */
export const branchOf = (thread: ThreadRecord): string | undefined => thread.worktrees?.find((w) => w.branch)?.branch || undefined;

/** The capped report the card shows unexpanded: its first [lines] lines. */
export function cappedReport(report: string, lines = 5): { text: string; more: boolean } {
  const all = report.trim().split("\n").filter((l) => l.trim());
  return { text: all.slice(0, lines).join("\n"), more: all.length > lines };
}

/**
 * Where a sub-thread's work stands on its coordinator's branch, as the
 * engine's merge at its last turn end left it: merged, conflicted (sent back
 * to resolve), pending, or undefined when it has no commits or none was tried.
 */
export type CoordinatorMerge = "merged" | "conflicted" | "pending";

export function mergeOf(thread: ThreadRecord): CoordinatorMerge | undefined {
  const state = thread.coordinatorMerge?.state;
  return state === "merged" || state === "conflicted" || state === "pending" ? state : undefined;
}

/** What each repo's merge said, one line each, for a row's tooltip. */
export const mergeDetail = (thread: ThreadRecord): string => (thread.coordinatorMerge?.repos ?? []).map((r) => r.message).join("\n");

/** How the group's work stands on the coordinator's branch, for the card's footer: merged and sent back of all. */
export function groupMerge(threads: readonly ThreadRecord[]): { merged: number; conflicted: number; total: number } {
  let merged = 0;
  let conflicted = 0;
  for (const t of threads) {
    const m = mergeOf(t);
    if (m === "merged") merged++;
    if (m === "conflicted") conflicted++;
  }
  return { merged, conflicted, total: threads.length };
}

/** How many sub-threads are in each state, for the card's title. */
export function tally(states: readonly SubThreadState[]): Partial<Record<SubThreadState, number>> {
  const out: Partial<Record<SubThreadState, number>> = {};
  for (const s of states) out[s] = (out[s] ?? 0) + 1;
  return out;
}

/** When the group settled: the latest of its reports and last turns, as epoch ms. */
export function settledAt(threads: readonly ThreadRecord[]): number {
  let latest = 0;
  for (const t of threads) {
    for (const at of [t.lastReportAt, t.lastWorkedAt]) {
      const ms = at ? Date.parse(at) : NaN;
      if (Number.isFinite(ms) && ms > latest) latest = ms;
    }
  }
  return latest;
}
