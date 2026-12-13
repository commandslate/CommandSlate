// What the client says about a thread's CI. The engine reads the checks and
// rolls them up (ci1); this only words them.
import type { CiCheck, CiMergeRequest, CiState, ThreadChecksRepo } from "../../engine/wire.ts";
import { l10n } from "../l10n.ts";

export type { CiCheck, CiMergeRequest, CiState, ThreadChecksRepo };

const ORDER: CiState[] = ["failed", "running", "pending", "passed", "skipped"];

/** A failure allowed to fail says so. */
export function stateLabel(check: CiCheck): string {
  switch (check.state) {
    case "failed":
      return check.allowedToFail ? l10n.ciStateFailedAllowed : l10n.ciStateFailed;
    case "running":
      return l10n.ciStateRunning;
    case "pending":
      return l10n.ciStatePending;
    case "passed":
      return l10n.ciStatePassed;
    case "skipped":
      return l10n.ciStateSkipped;
  }
}

/** Finished, or still running as of [now]; none before it starts. */
function durationOf(check: CiCheck, now: number): number | undefined {
  const start = check.startedAt;
  if (start === undefined) return undefined;
  const end = check.finishedAt ?? (check.state === "running" || check.state === "pending" ? now : undefined);
  if (end === undefined || end < start) return undefined;
  return end - start;
}

/** "45s", "2m 5s", "1h 3m". */
function formatDuration(ms: number): string {
  const seconds = Math.floor(ms / 1000);
  if (seconds < 60) return l10n.ciSeconds(seconds);
  if (seconds < 3600) return l10n.ciMinutesSeconds(Math.floor(seconds / 60), seconds % 60);
  return l10n.threadCardHoursMinutes(Math.floor(seconds / 3600), Math.floor((seconds % 3600) / 60));
}

/** A check's state and how long it took: "Failed · 2m 5s". */
/** How long a check took, or has taken as of [now]: "2m 5s"; none before it starts. */
export function checkDuration(check: CiCheck, now: number): string | undefined {
  const took = durationOf(check, now);
  return took === undefined ? undefined : formatDuration(took);
}

/**
 * A run as a whole, from its first job's start to its last one's finish, or
 * to [now] while any job runs or waits: "took 5m 2s", "running 3m 10s". None
 * before a job has started.
 */
export function runSpan(checks: CiCheck[], now: number): string | undefined {
  const starts = checks.flatMap((c) => (c.startedAt === undefined ? [] : [c.startedAt]));
  if (starts.length === 0) return undefined;
  const start = Math.min(...starts);
  const going = checks.some((c) => c.state === "running" || c.state === "pending");
  const end = going ? now : Math.max(start, ...checks.flatMap((c) => (c.finishedAt === undefined ? [] : [c.finishedAt])));
  const took = formatDuration(end - start);
  return going ? l10n.ciRunRunning(took) : l10n.ciRunTook(took);
}

/** The state a check counts as: a failure allowed to fail blocks nothing, so it counts as skipped. */
export const countedState = (check: CiCheck): CiState => (check.state === "failed" && check.allowedToFail ? "skipped" : check.state);

/** How many checks across [repos] count as each state. */
export function tallyChecks(repos: { checks: CiCheck[] }[]): Record<CiState, number> {
  const tally: Record<CiState, number> = { failed: 0, running: 0, pending: 0, passed: 0, skipped: 0 };
  for (const repo of repos) for (const check of repo.checks) tally[countedState(check)] += 1;
  return tally;
}

/** The states worst first, as the panel groups and counts them. */
export const CI_STATES: readonly CiState[] = ORDER;

export function checkDetail(check: CiCheck, now: number): string {
  const took = durationOf(check, now);
  return took === undefined ? stateLabel(check) : `${stateLabel(check)} · ${formatDuration(took)}`;
}

/** Worst first; a failure allowed to fail sorts with the skipped, as it blocks nothing. */
export function sortChecks(checks: CiCheck[]): CiCheck[] {
  const rank = (c: CiCheck) => ORDER.indexOf(c.state === "failed" && c.allowedToFail ? "skipped" : c.state);
  return [...checks].sort((a, b) => rank(a) - rank(b));
}

/** Whether [url] is a web page openPage can open. */
export const opensInBrowser = (url: string | undefined): url is string => !!url && /^https?:/.test(url);

/** "PR #7", "MR !12", or the bare kind when the number is unknown. */
export function requestRef(request: { saysMergeRequest?: boolean; number?: number }): string {
  const kind = request.saysMergeRequest ? l10n.ciMergeRequest : l10n.ciPullRequest;
  if (request.number === undefined) return kind;
  return `${kind} ${request.saysMergeRequest ? "!" : "#"}${request.number}`;
}

/** Why a repo shows no checks; nothing when it has them. */
export function noteText(note: ThreadChecksRepo["note"]): string | undefined {
  switch (note) {
    case "noPipeline":
      return l10n.ciNoteNoPipeline;
    case "signedOut":
      return l10n.ciNoteSignedOut;
    case "noCli":
      return l10n.ciNoteNoCli;
    case "unsupported":
      return l10n.ciNoteUnsupported;
    case "unpushed":
      return l10n.ciNoteUnpushed;
    case "none":
      return undefined;
  }
}

/** Opens a check's or a PR's page in the operator's browser. */
export function openPage(url: string | undefined): void {
  if (url && /^https?:/.test(url)) window.open(url);
}
