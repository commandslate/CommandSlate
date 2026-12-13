// Neutral sample git for Source Control's stories: a checkout's status, its
// history, branches and diffs as `git` prints them, answered through the
// bridge's `gitRead`, plus the ship plans and worktrees the engine sends.
import type { Checkout, CommitDetailReply, MergeStateReply, ShipItem, WorktreeRow } from "../../src/engine/wire.ts";
import type { ShipPlan } from "../../src/renderer/store.ts";
import type { AskHandler } from "../mocks/index.ts";

export const ROOT = "/Users/sample/Developer/Workspaces/acme";
const WORKTREES = "/Users/sample/.cs/wt";

/** The thread's own worktree of acme-api, a feature branch ahead of and behind its upstream. */
export const API_CHECKOUT: Checkout = {
  folder: `${ROOT}/acme-api`,
  path: `${WORKTREES}/acme-api-t4f2a9`,
  worktree: true,
  branch: "feature/rate-limits",
  upstream: true,
  ahead: 2,
  behind: 1,
  changed: 5,
  added: 184,
  deleted: 22,
  base: "main",
  behindBase: 3,
  conflictFiles: [],
};

/** acme-web worked in its main checkout, on main and level with origin. */
export const WEB_CHECKOUT: Checkout = { folder: `${ROOT}/acme-web`, path: `${ROOT}/acme-web`, worktree: false, branch: "main", upstream: true, ahead: 0, behind: 0, changed: 0 };

/** A repo whose folder is gone, as the engine reports it. */
export const MISSING_CHECKOUT: Checkout = { folder: `${ROOT}/acme-docs`, path: `${ROOT}/acme-docs`, worktree: false, error: "The folder is missing or not a git work tree" };

/** Bytes as the engine sends `gitOutput.stdout`: base64 of the UTF-8. */
export function base64(text: string): string {
  let binary = "";
  for (const byte of new TextEncoder().encode(text)) binary += String.fromCharCode(byte);
  return btoa(binary);
}

export const gitOutput = (stdout: string, exitCode = 0, stderr = "") => ({ type: "gitOutput" as const, exitCode, stdout: base64(stdout), stderr, inProcess: true });

// ------------------------------------------------------------ status

/** `git status --porcelain=v1 -z`: two staged, four not (one file on both sides), one untracked. */
export const STATUS = ["M  src/limits/bucket.ts", "A  src/limits/config.ts", "MM README.md", " M src/server.ts", " D src/legacy/throttle.ts", "?? docs/rate-limits.md", ""].join("\0");
export const STATUS_UNSTAGED = [" M src/server.ts", "?? docs/rate-limits.md", ""].join("\0");
export const STATUS_CONFLICTED = ["UU src/server.ts", "AA src/limits/config.ts", " M README.md", ""].join("\0");
export const STATUS_CLEAN = "";

// ------------------------------------------------------------ history

type Commit = { short: string; parents: string[]; subject: string; author: string; when: string; refs?: string; date?: string; body?: string };

/** A short hash as a full one: the graph only needs them to be distinct. */
const full = (short: string) => short.padEnd(40, "0");

/** The log the graph reads, newest first, in topological order: a feature branch with main merged into it. */
export const COMMITS: Commit[] = [
  {
    short: "9f3c2a1",
    parents: ["7e1b044"],
    subject: "feat(limits): per-key token buckets",
    author: "Sample Author",
    when: "12 minutes ago",
    refs: "HEAD -> refs/heads/feature/rate-limits",
    date: "2026-11-30T14:07:22+00:00",
    body: "Each API key gets its own bucket, refilled at the configured rate.\nBursts above the limit answer 429 with Retry-After.",
  },
  { short: "7e1b044", parents: ["5d0a9c3"], subject: "test(limits): cover burst refill", author: "Sample Author", when: "40 minutes ago", refs: "refs/remotes/origin/feature/rate-limits" },
  { short: "5d0a9c3", parents: ["4c8e21f", "3b7f6d2"], subject: "Merge branch 'main' into feature/rate-limits", author: "Sample Author", when: "2 hours ago" },
  { short: "4c8e21f", parents: ["2a6d5e0"], subject: "feat(limits): read the limits from config", author: "Sample Author", when: "3 hours ago" },
  { short: "3b7f6d2", parents: ["2a6d5e0"], subject: "fix(api): close idle sockets after 30 s", author: "Another Author", when: "5 hours ago", refs: "refs/remotes/origin/main, refs/heads/main" },
  { short: "2a6d5e0", parents: ["1f5c4b9"], subject: "chore(release): 2.4.0", author: "Another Author", when: "2 days ago", refs: "tag: refs/tags/v2.4.0" },
  { short: "1f5c4b9", parents: ["0e4b3a8"], subject: "docs: describe the public API", author: "Another Author", when: "3 days ago" },
  { short: "0e4b3a8", parents: [], subject: "Initial commit", author: "Another Author", when: "2 weeks ago" },
];

/** `git log` in `graphArgs`'s format. */
export const logOf = (commits: Commit[]): string =>
  commits.map((c) => [full(c.short), c.short, c.parents.map(full).join(" "), c.subject, c.author, c.when, c.refs ?? "", c.date ?? "", c.body ?? ""].join("\x1f") + "\x1e").join("\n");

export const LOG = logOf(COMMITS);

export const BRANCHES = ["feature/rate-limits", "main", "fix/socket-timeouts", "spike/redis-buckets", "release/2.4"];

// ------------------------------------------------------------ diffs

const SERVER_DIFF = [
  "diff --git a/src/server.ts b/src/server.ts",
  "index 3b18e51..a9c2f04 100644",
  "--- a/src/server.ts",
  "+++ b/src/server.ts",
  '@@ -10,9 +10,12 @@ import { createServer } from "node:http";',
  ' import { createApp } from "./app.ts";',
  ' import { logger } from "./logger.ts";',
  '+import { rateLimit } from "./limits/bucket.ts";',
  " ",
  " const app = createApp();",
  "-app.use(logger());",
  '+app.use(logger({ level: "info" }));',
  "+app.use(rateLimit({ perKey: 60, burst: 10 }));",
  " ",
  " const server = createServer(app.handle);",
  "-server.listen(8080);",
  "+server.keepAliveTimeout = 30_000;",
  "+server.listen(Number(process.env.PORT ?? 8080));",
  "",
].join("\n");

const README_DIFF = [
  "diff --git a/README.md b/README.md",
  "index 81c0e2d..f4a1b9e 100644",
  "--- a/README.md",
  "+++ b/README.md",
  "@@ -1,5 +1,8 @@",
  " # acme-api",
  " ",
  " The public API behind acme-web and the mobile apps.",
  "+",
  "+Requests are rate limited per API key: 60 a minute, with bursts of 10.",
  "+See docs/rate-limits.md.",
  " ",
  " ## Running it",
  "",
].join("\n");

const NEW_FILE_DIFF = [
  "diff --git a/docs/rate-limits.md b/docs/rate-limits.md",
  "new file mode 100644",
  "index 0000000..c3d9e11",
  "--- /dev/null",
  "+++ b/docs/rate-limits.md",
  "@@ -0,0 +1,6 @@",
  "+# Rate limits",
  "+",
  "+Each API key has a bucket of 10 tokens that refills at one a second.",
  "+A request takes a token; with none left it is answered 429.",
  "+",
  "+The limits are read from `limits.perKey` and `limits.burst` in config.",
  "",
].join("\n");

const DELETED_DIFF = [
  "diff --git a/src/legacy/throttle.ts b/src/legacy/throttle.ts",
  "deleted file mode 100644",
  "index 5e2c7a0..0000000",
  "--- a/src/legacy/throttle.ts",
  "+++ /dev/null",
  "@@ -1,4 +0,0 @@",
  "-// Superseded by src/limits/bucket.ts.",
  "-export function throttle(ms: number) {",
  "-  return (next: () => void) => setTimeout(next, ms);",
  "-}",
  "",
].join("\n");

/** Each changed file's diff, by path. */
const DIFFS: Record<string, string> = {
  "src/server.ts": SERVER_DIFF,
  "README.md": README_DIFF,
  "docs/rate-limits.md": NEW_FILE_DIFF,
  "src/legacy/throttle.ts": DELETED_DIFF,
  "src/limits/bucket.ts": [
    "diff --git a/src/limits/bucket.ts b/src/limits/bucket.ts",
    "--- a/src/limits/bucket.ts",
    "+++ b/src/limits/bucket.ts",
    "@@ -1,3 +1,6 @@",
    " export type Bucket = { tokens: number; at: number };",
    "+",
    "+/** Refills at [rate] a second, up to [burst]. */",
    "+export const refill = (b: Bucket, now: number, rate: number, burst: number): Bucket => ({ tokens: Math.min(burst, b.tokens + ((now - b.at) / 1000) * rate), at: now });",
    "",
  ].join("\n"),
  "src/limits/config.ts": [
    "diff --git a/src/limits/config.ts b/src/limits/config.ts",
    "new file mode 100644",
    "--- /dev/null",
    "+++ b/src/limits/config.ts",
    "@@ -0,0 +1,2 @@",
    "+export const perKey = 60;",
    "+export const burst = 10;",
    "",
  ].join("\n"),
};

/** `git diff --name-status` and `--numstat` against the branch's base. */
const NAME_STATUS = ["M\tsrc/server.ts", "M\tREADME.md", "A\tsrc/limits/bucket.ts", "A\tsrc/limits/config.ts", "D\tsrc/legacy/throttle.ts", "M\tassets/logo.png", ""].join("\n");
const NUMSTAT = ["6\t2\tsrc/server.ts", "3\t0\tREADME.md", "48\t0\tsrc/limits/bucket.ts", "2\t0\tsrc/limits/config.ts", "0\t4\tsrc/legacy/throttle.ts", "-\t-\tassets/logo.png", ""].join("\n");

// ------------------------------------------------------------ the handler

export type SampleGit = {
  status?: string;
  log?: string;
  branches?: string[];
  diffs?: Record<string, string>;
  /** Whether the branch shares history with its target; without it the Diff dialog shows only what is uncommitted. */
  shared?: boolean;
  nameStatus?: string;
  numstat?: string;
  commits?: number;
};

/**
 * Answers `gitRead` as git would for the sample checkout: status, the log,
 * branches, a merge base, diff summaries and each file's diff, picked out
 * by the arguments Source Control passes.
 */
export function gitRead(sample: SampleGit = {}): AskHandler<"gitRead"> {
  const diffs = sample.diffs ?? DIFFS;
  return ({ args }) => {
    const [command] = args;
    const path = args.at(-1) ?? "";
    switch (command) {
      case "status":
        return gitOutput(sample.status ?? STATUS);
      case "log":
        return gitOutput(sample.log ?? LOG);
      case "for-each-ref":
        return gitOutput((sample.branches ?? BRANCHES).join("\n"));
      case "merge-base":
        return sample.shared === false ? gitOutput("", 1) : gitOutput(`${"3b7f6d2".padEnd(40, "0")}\n`);
      case "rev-list":
        return gitOutput(`${sample.commits ?? 3}\n`);
      case "diff":
        if (args.includes("--name-status")) return gitOutput(sample.nameStatus ?? NAME_STATUS);
        if (args.includes("--numstat")) {
          // An untracked file's own count: every line of it is added.
          if (args.includes("--no-index")) return gitOutput(`${(diffs[path] ?? "").split("\n").filter((l) => l.startsWith("+") && !l.startsWith("+++")).length}\t0\t${path}\n`, 1);
          return gitOutput(sample.numstat ?? NUMSTAT);
        }
        return gitOutput(diffs[path] ?? "", args.includes("--no-index") ? 1 : 0);
      default:
        return gitOutput("");
    }
  };
}

/** A `gitRead` the engine refused, as a checkout that went away would be. */
export const gitRefused =
  (reason = "fatal: not a git repository (or any of the parent directories): .git"): AskHandler<"gitRead"> =>
  () => ({ ok: false, reason });

/** A write git took. */
export const gitWritten: AskHandler<"gitWrite"> = () => ({ type: "gitWritten", ok: true, message: "" });

/** A write git said no to, in git's words. */
export const gitWriteRefused =
  (message: string): AskHandler<"gitWrite"> =>
  () => ({ type: "gitWritten", ok: false, message });

// ------------------------------------------------------------ ship plans

const on = (kind: string): ShipItem => ({ kind, enabled: true });
const off = (kind: string, reason: string, more: { count?: number; detail?: string } = {}): ShipItem => ({ kind, enabled: false, reason: { kind: reason, ...more } });

const BASE = { type: "shipPlan" as const, branch: "feature/rate-limits", target: "main", upstream: "origin/feature/rate-limits", host: "github" as const };

const DRAFT = {
  title: "Rate limit the public API per key",
  body: "Adds a token bucket per API key (60 a minute, bursts of 10), read from config.\n\n- Closes idle sockets after 30 s\n- Documents the limits in docs/rate-limits.md",
  commits: ["feat(limits): per-key token buckets", "test(limits): cover burst refill", "feat(limits): read the limits from config"],
  pushes: true,
};

/** Staged work and a message: Commit leads, with Commit and push beside it. */
export const PLAN_COMMIT: ShipPlan = {
  ...BASE,
  primary: on("commit"),
  menu: [on("commitAndPush"), off("openPr", "uncommitted"), off("pushToMain", "uncommitted"), off("push", "uncommitted"), off("mergeLocal", "uncommitted"), on("checkAgain")],
  dirty: 6,
  ahead: 2,
  behind: 0,
  aheadOfTarget: 3,
};

/** A dirty tree with nothing in the commit box: the step waits on a commit. */
export const PLAN_COMMIT_FIRST: ShipPlan = {
  ...BASE,
  primary: off("commitFirst", "uncommitted"),
  menu: [off("openPr", "uncommitted"), off("pushToMain", "uncommitted"), off("push", "uncommitted"), off("mergeLocal", "uncommitted"), on("checkAgain")],
  dirty: 6,
  ahead: 2,
  aheadOfTarget: 3,
};

/** Committed and clean, no request yet: Open pull request leads. */
export const PLAN_OPEN_PR: ShipPlan = {
  ...BASE,
  primary: on("openPr"),
  menu: [on("openPr"), on("pushToMain"), on("push"), on("mergeLocal"), on("checkAgain")],
  dirty: 0,
  ahead: 2,
  aheadOfTarget: 3,
  draft: DRAFT,
};

/** The same on GitLab, where it is a merge request. */
export const PLAN_OPEN_MR: ShipPlan = { ...PLAN_OPEN_PR, host: "gitlab", upstream: "origin/feature/rate-limits" };

/** A request is open already: View pull request, with the push of the newer commits first. */
export const PLAN_VIEW_PR: ShipPlan = {
  ...BASE,
  primary: on("push"),
  menu: [on("viewPr"), off("pushToMain", "behindUpstream"), on("push"), on("mergeLocal"), on("checkAgain")],
  dirty: 0,
  ahead: 1,
  aheadOfTarget: 3,
  request: { url: "https://github.com/acme/acme-api/pull/412", title: "Rate limit the public API per key", number: 412, open: true, merged: false, draft: false },
};

/** Behind its upstream: Pull leads, and pushing waits on it. */
export const PLAN_PULL: ShipPlan = {
  ...BASE,
  primary: on("pull"),
  menu: [on("openPr"), off("pushToMain", "behindUpstream"), off("push", "behindUpstream"), off("mergeLocal", "conflicts", { count: 2 }), on("checkAgain")],
  dirty: 0,
  ahead: 2,
  behind: 1,
  aheadOfTarget: 3,
  draft: DRAFT,
};

/** On main with nothing to push. */
export const PLAN_UP_TO_DATE: ShipPlan = {
  ...BASE,
  branch: "main",
  upstream: "origin/main",
  primary: off("upToDate", "upToDate"),
  menu: [off("openPr", "onDefaultBranch"), off("pushToMain", "onDefaultBranch"), off("push", "nothingToPush"), off("mergeLocal", "onDefaultBranch"), on("checkAgain")],
  dirty: 0,
  ahead: 0,
  aheadOfTarget: 0,
};

/** The host's CLI is signed out, so a request cannot be opened until it is. */
export const PLAN_SIGNED_OUT: ShipPlan = {
  ...PLAN_OPEN_PR,
  primary: { kind: "openPr", enabled: true, setup: true },
  menu: [{ kind: "openPr", enabled: true, setup: true }, on("pushToMain"), on("push"), on("mergeLocal"), on("checkAgain")],
  draft: undefined,
  setup: { problem: "signedOut", cli: "gh", detail: "You are not logged into any GitHub hosts.", loginCommand: "gh auth login --hostname github.com" },
};

/** A detached HEAD: nothing ships. */
export const PLAN_NO_BRANCH: ShipPlan = { type: "shipPlan", primary: off("unavailable", "noBranch"), menu: [on("checkAgain")] };

export const shipPlan =
  (plan: ShipPlan): AskHandler<"shipPlan"> =>
  () =>
    plan;

// ------------------------------------------------------------ worktrees

/** Every checkout of the workspace's repos, each with what keeps it. */
export const WORKTREE_ROWS: WorktreeRow[] = [
  { repo: `${ROOT}/acme-api`, path: `${ROOT}/acme-api`, primary: true, missing: false, locked: false, branch: "main", upstream: true, merged: true, live: false, kept: "primary" },
  {
    repo: `${ROOT}/acme-api`,
    path: `${WORKTREES}/acme-api-t4f2a9`,
    primary: false,
    missing: false,
    locked: false,
    branch: "feature/rate-limits",
    upstream: true,
    unpushed: 1,
    dirty: true,
    threadId: "t-4f2a9",
    threadTitle: "Rate limit the public API",
    live: true,
    kept: "thread",
  },
  { repo: `${ROOT}/acme-api`, path: `${WORKTREES}/acme-api-t81c0e`, primary: false, missing: false, locked: false, branch: "spike/redis-buckets", upstream: false, unpushed: 4, live: false, kept: "dirty", dirty: true },
  { repo: `${ROOT}/acme-api`, path: `${WORKTREES}/acme-api-t2d7b3`, primary: false, missing: false, locked: false, branch: "fix/socket-timeouts", upstream: true, merged: true, live: false },
  { repo: `${ROOT}/acme-api`, path: `${WORKTREES}/acme-api-t6a1f4`, primary: false, missing: false, locked: false, branch: "chore/bump-deps", upstream: false, unpushed: 2, live: false },
  { repo: `${ROOT}/acme-web`, path: `${ROOT}/acme-web`, primary: true, missing: false, locked: false, branch: "main", upstream: true, live: false, kept: "primary" },
  // A folder gone from disk with git's record left: Clear record takes it.
  { repo: `${ROOT}/acme-web`, path: `${WORKTREES}/acme-web-t5e9a1`, primary: false, missing: true, locked: true, live: false },
  { repo: `${ROOT}/acme-web`, path: `${WORKTREES}/acme-web-t3c8d0`, primary: false, missing: false, locked: false, branch: "fix/nav-focus", upstream: true, merged: true, live: false },
  { repo: `${ROOT}/acme-web`, path: `${WORKTREES}/acme-web-t9b4c2`, primary: false, missing: false, locked: false, branch: "feat/dark-mode", upstream: true, live: true, kept: "live" },
  // An idle thread's worktree: kept until the repo comes off the thread.
  {
    repo: `${ROOT}/acme-web`,
    path: `${WORKTREES}/acme-web-t7d2e5`,
    primary: false,
    missing: false,
    locked: false,
    branch: "feature/onboarding-copy",
    upstream: true,
    merged: true,
    dirty: false,
    threadId: "t-7d2e5",
    threadTitle: "Rewrite the onboarding copy",
    live: false,
    kept: "thread",
  },
  // A marked folder git no longer lists: its bytes are all that is left.
  { repo: `${ROOT}/acme-web`, path: `${WORKTREES}/acme-web-t1a0f8`, primary: false, missing: false, locked: false, stray: true, branch: "fix/old-footer", live: false },
];

// ------------------------------------------------------------ commit detail

/** The graph's newest commit as `commitDetail` answers it (cdetail1). */
export const COMMIT_DETAIL: CommitDetailReply = {
  type: "commitDetail",
  hash: full("9f3c2a1"),
  short: "9f3c2a1",
  author: "Sample Author",
  email: "author@example.com",
  date: "2026-03-14T10:12:00+00:00",
  relative: "12 minutes ago",
  parents: [full("7e1b044")],
  subject: "feat(limits): per-key token buckets",
  body: "Each API key gets a bucket of 10 tokens that refills at one a second.\n\nThe old throttle goes: the buckets replace it.",
  files: [
    { status: "modified", path: "src/server.ts", added: 6, deleted: 2 },
    { status: "added", path: "src/limits/bucket.ts", added: 48, deleted: 0 },
    { status: "deleted", path: "src/legacy/throttle.ts", added: 0, deleted: 4 },
    { status: "renamed", path: "docs/rate-limits.md", oldPath: "docs/limits.md", added: 3, deleted: 1 },
    { status: "modified", path: "assets/logo.png", binary: true },
  ],
};

/** A merge commit: two parents, files against the first. */
export const MERGE_DETAIL: CommitDetailReply = {
  ...COMMIT_DETAIL,
  hash: full("5d0a9c3"),
  short: "5d0a9c3",
  relative: "2 hours ago",
  parents: [full("4c8e21f"), full("3b7f6d2")],
  subject: "Merge branch 'main' into feature/rate-limits",
  body: "",
  files: [{ status: "modified", path: "src/server.ts", added: 1, deleted: 1 }],
};

export const commitDetail =
  (detail: CommitDetailReply = COMMIT_DETAIL): AskHandler<"commitDetail"> =>
  () =>
    detail;

/** Each file's diff from DIFFS, or none for a binary one. */
export const commitFileDiff: AskHandler<"commitFileDiff"> = ({ path }) => ({ type: "commitFileDiff", path, text: DIFFS[path] ?? "", cut: false });

// ------------------------------------------------------------ conflicts

/** A merge of main into the feature branch, stopped on two files (conflict1). */
export const MERGE_STOPPED: MergeStateReply = {
  type: "mergeState",
  inProgress: true,
  operation: "merge",
  ours: "feature/rate-limits",
  theirs: "main",
  files: [
    { path: "src/server.ts", kind: "bothModified", stages: [1, 2, 3] },
    { path: "src/legacy/throttle.ts", kind: "deletedByUs", stages: [1, 3] },
  ],
};

/** A rebase on its second of four commits. */
export const REBASE_STOPPED: MergeStateReply = {
  type: "mergeState",
  inProgress: true,
  operation: "rebase",
  ours: "3b7f6d2",
  theirs: "4c8e21f feat(limits): read the limits from config",
  files: [{ path: "src/limits/config.ts", kind: "bothAdded", stages: [2, 3] }],
  step: 2,
  steps: 4,
};

/** Every file resolved, the merge waiting on Continue. */
export const MERGE_RESOLVED: MergeStateReply = { ...MERGE_STOPPED, files: [] };

export const NOTHING_STOPPED: MergeStateReply = { type: "mergeState", inProgress: false, files: [] };

export const mergeState =
  (state: MergeStateReply = MERGE_STOPPED): AskHandler<"mergeState"> =>
  () =>
    state;

/** The instruction the engine writes when no agent took the conflicts. */
export const CONFLICT_TEXT = "[board] A merge of main into feature/rate-limits stopped on conflicts in acme-api.\n\nConflicted:\n- src/server.ts (both changed)\n- src/legacy/throttle.ts (deleted here)\n\nResolve each, stage it, then run git commit --no-edit. Do not abort.";
