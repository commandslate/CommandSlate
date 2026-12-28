// How long one engine request may take before this app gives it up.

/** Requests that read a host's CLI, given a minute rather than half of one. */
const SLOW_ASKS: ReadonlySet<string> = new Set([
  "hostRepos",
  "writePullRequestText",
  "threadChecks",
  "ciFailures",
  "pullRequests",
  "pullRequestLog",
  "pullRequestComments",
  "pullRequestReview",
  "pullRequestFile",
  "pullRequestViewed",
  "findWorkspaceIcon",
  "prepareMirroredRepos",
  "shipPlan",
  "importableConversations",
  "importConversation",
]);
/** Requests that push, pull or open a request (git over the network and then the host's CLI) or start an added agent that may download itself first: half a minute cuts these short on a slow link. */
const NETWORK_WRITES: ReadonlySet<string> = new Set(["ship", "gitWrite", "prepareThreadMove", "finishThreadMove", "abortThreadMove", "dropMovedThreads", "acpAgentAction", "submitPullRequestReview", "replyPullRequest"]);
/** A thread move's push waits on the operator's confirm card (up to ten minutes) and its import fetches every branch. */
const LONG_ASKS: ReadonlySet<string> = new Set(["cloneRepo", "prepareMirroredRepos", "pushThreadMove", "importThread"]);

/** How long a request of [type] is waited on, in ms. */
export const timeoutOf = (type: string): number => (LONG_ASKS.has(type) ? 900_000 : NETWORK_WRITES.has(type) ? 180_000 : SLOW_ASKS.has(type) ? 60_000 : 30_000);
