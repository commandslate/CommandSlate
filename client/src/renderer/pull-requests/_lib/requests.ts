// What the Pull requests panel works out from the engine's list (pr1): the
// counts over it and which of a request's checks count as failures.
import type { CiCheck, PullRequest, PullRequestsRepo } from "../../../engine/wire.ts";
import { countedState } from "../../ci/ci.ts";

export type { PullRequest, PullRequestsRepo };

/** A request's failures that count: ones allowed to fail block nothing. */
export const failuresOf = (request: PullRequest): CiCheck[] => request.checks.filter((c) => countedState(c) === "failed");

/** How many requests are open, and how many of those have a failure, a check still going, or all passed. */
export function tallyRequests(repos: PullRequestsRepo[]): { open: number; failing: number; running: number; passing: number } {
  const tally = { open: 0, failing: 0, running: 0, passing: 0 };
  for (const repo of repos)
    for (const request of repo.requests) {
      if (request.state !== "open") continue;
      tally.open += 1;
      if (request.checksState === "failed") tally.failing += 1;
      else if (request.checksState === "running" || request.checksState === "pending") tally.running += 1;
      else if (request.checksState === "passed") tally.passing += 1;
    }
  return tally;
}

/** Every counting failure on the open requests across [repos], each with the repo and branch it failed on, as Fix in thread briefs them. */
export const openFailures = (repos: PullRequestsRepo[]): { repo: { repo: string; branch: string }; check: CiCheck }[] =>
  repos.flatMap((repo) =>
    repo.requests.filter((r) => r.state === "open").flatMap((request) => failuresOf(request).map((check) => ({ repo: { repo: repo.repo, branch: request.branch }, check }))),
  );

const JUST_PUSHED_MS = 5 * 60_000;

/** Whether any open request or merged request's target branch has a check still running or queued. */
export const hasRunningChecks = (repos: PullRequestsRepo[]): boolean =>
  repos.some((repo) =>
    repo.requests.some(
      (r) =>
        (r.state === "open" && (r.checksState === "running" || r.checksState === "pending")) ||
        (r.state === "merged" && (r.targetChecksState === "running" || r.targetChecksState === "pending")),
    ),
  );

/**
 * Whether an open request moved a moment ago and has no checks yet, or a merged
 * request landed a moment ago and its target branch has no checks yet: a push
 * or merge just landed and the host has not started its run, so the list is
 * worth rereading soon rather than left saying there are none.
 */
export const awaitingChecks = (repos: PullRequestsRepo[], now: number): boolean =>
  repos.some((repo) =>
    repo.requests.some(
      (r) =>
        r.updatedAt !== undefined &&
        now - r.updatedAt < JUST_PUSHED_MS &&
        ((r.state === "open" && r.checks.length === 0) || (r.state === "merged" && Boolean(r.into) && (r.targetChecks?.length ?? 0) === 0)),
    ),
  );

/** What a request's icon and label say: a draft is an open one not ready yet. */
export const standingOf = (request: PullRequest): "open" | "draft" | "merged" | "closed" => (request.state === "open" && request.draft ? "draft" : request.state);
