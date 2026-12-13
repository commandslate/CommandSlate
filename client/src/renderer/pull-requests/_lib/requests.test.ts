import assert from "node:assert/strict";
import { test } from "node:test";

import { awaitingChecks, failuresOf, hasRunningChecks, standingOf, tallyRequests, type PullRequest, type PullRequestsRepo } from "./requests.ts";

const NOW = Date.UTC(2026, 11, 6, 17, 0);

const request = (more: Partial<PullRequest> = {}): PullRequest => ({
  title: "Rate limit",
  state: "open",
  draft: false,
  saysMergeRequest: false,
  branch: "feature/x",
  checks: [],
  ...more,
});

const repo = (...requests: PullRequest[]): PullRequestsRepo => ({ repo: "api", dir: "/repos/api", note: "none", requests });

test("only open requests are tallied, a failing one once and never as running too", () => {
  const tally = tallyRequests([
    repo(request({ checksState: "failed" }), request({ checksState: "running" }), request({ checksState: "pending" }), request({ checksState: "passed" })),
    repo(request({ state: "merged", checksState: "failed" }), request({ state: "closed", checksState: "running" })),
  ]);
  assert.deepEqual(tally, { open: 4, failing: 1, running: 2, passing: 1 });
});

test("a failed check allowed to fail is not one of a request's failures", () => {
  const failed = { name: "test", state: "failed" as const, allowedToFail: false };
  const flaky = { name: "flaky", state: "failed" as const, allowedToFail: true };
  const passed = { name: "lint", state: "passed" as const, allowedToFail: false };
  assert.deepEqual(failuresOf(request({ checks: [failed, flaky, passed] })).map((c) => c.name), ["test"]);
});

test("an open request pushed a moment ago with no checks yet is worth rereading soon", () => {
  assert.equal(awaitingChecks([repo(request({ updatedAt: NOW - 60_000 }))], NOW), true);
  // A merged request that just landed into a target branch with no target checks yet is also worth rereading soon.
  assert.equal(awaitingChecks([repo(request({ state: "merged", into: "staging", updatedAt: NOW - 60_000 }))], NOW), true);
  // Its run started, it settled long ago, it has no target branch, or the host gave no time: nothing to wait for.
  assert.equal(awaitingChecks([repo(request({ updatedAt: NOW - 60_000, checks: [{ name: "test", state: "running", allowedToFail: false }] }))], NOW), false);
  assert.equal(awaitingChecks([repo(request({ state: "merged", into: "staging", updatedAt: NOW - 60_000, targetChecks: [{ name: "deploy", state: "running", allowedToFail: false }] }))], NOW), false);
  assert.equal(awaitingChecks([repo(request({ updatedAt: NOW - 6 * 60_000 }))], NOW), false);
  assert.equal(awaitingChecks([repo(request({ state: "merged", updatedAt: NOW - 60_000 }))], NOW), false);
  assert.equal(awaitingChecks([repo(request())], NOW), false);
});

test("hasRunningChecks counts open checks and merged target branch checks", () => {
  assert.equal(hasRunningChecks([repo(request({ checksState: "running" }))]), true);
  assert.equal(hasRunningChecks([repo(request({ state: "merged", targetChecksState: "running" }))]), true);
  assert.equal(hasRunningChecks([repo(request({ state: "merged", targetChecksState: "passed" }))]), false);
  assert.equal(hasRunningChecks([repo(request({ state: "closed", checksState: "running" }))]), false);
});

test("a draft is an open request not ready yet; merged and closed say so whatever the draft flag", () => {
  assert.equal(standingOf(request({ draft: true })), "draft");
  assert.equal(standingOf(request()), "open");
  assert.equal(standingOf(request({ state: "merged", draft: true })), "merged");
  assert.equal(standingOf(request({ state: "closed" })), "closed");
});
