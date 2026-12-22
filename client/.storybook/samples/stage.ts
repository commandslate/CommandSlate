// The staged stills (e2e/stills/staged.spec.ts): a whole window drawn from
// this data, with no engine and no agent, so the pictures cost no tokens.
// One space of six repos, and a thread that brings all six in line with the
// space's config guideline: it plans, edits each repo, opens six pull
// requests, fixes the one whose checks fail and merges them one by one.
// Each scene is a moment of that thread. Times are relative to the moment
// the story loads, so "4m" and the check durations stay true.
import type { ChatMessage, ChatTodo, Checkout, CiCheck, PullRequest, PullRequestsRepo, ThreadCi, ThreadListRow, ThreadRecord, Workspace } from "../../src/engine/wire.ts";
import type { Layout } from "../../src/renderer/deck/_lib/layout.ts";
import { copiedLines } from "../../src/renderer/lib/partLayout.ts";
import { ROW_PRESETS, storedRowLayout, type RowItem } from "../../src/renderer/sidebar/rowLayout.ts";
import type { State, ThreadWork } from "../../src/renderer/store.ts";
import type { BridgeMock } from "../mocks/index.ts";
import { SAMPLE_MACHINE } from "../mocks/index.ts";
import { READY, RESOURCES } from "../mocks/sampleBoard.ts";
import { iconUrl, NORTHWIND_ICON } from "./projectIcons.ts";
import { PROVIDERS } from "./sidebar.tsx";

/**
 * The settings every staged still wears: dark, and the One line thread rows,
 * as the engine-run stills have them (STILLS_ROWS in e2e/harness.ts).
 */
export const STILLS_SETTINGS: State["settings"] = {
  themeMode: "dark",
  threadRows: storedRowLayout({ lines: copiedLines<RowItem>(ROW_PRESETS.oneLine), density: "comfortable" }),
};

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const now = Date.now();
const ago = (millis: number) => now - millis;
const iso = (millis: number) => new Date(ago(millis)).toISOString();

export const ROOT = "/Users/sample/Developer/Workspaces/northwind";
const WORKSPACE_DIR = "/Users/sample/.commandslate/workspaces/northwind";

/** The six repos, in the order the thread merges them: what the others read first. */
export const REPOS = ["infra", "billing-api", "notify-worker", "gateway", "web-app", "mobile-app"] as const;
type Repo = (typeof REPOS)[number];
const dir = (repo: string) => `${ROOT}/${repo}`;

export const NORTHWIND: Workspace = { name: "northwind", label: "Northwind", workspaceDir: WORKSPACE_DIR, root: ROOT, folders: REPOS.map(dir), lastOpened: iso(0), icon: iconUrl(NORTHWIND_ICON) };

export const BRANCH = "chore/config-guideline";
export const THREAD_ID = "t-config";

const worktree = (repo: string, branch = BRANCH) => ({ folder: dir(repo).toLowerCase(), path: `/Users/sample/.cs/wt/${repo}-c0f1g`, branch, provenance: "created" as const, baseBranch: "main" });

// ------------------------------------------------------------ the scenes

/**
 * The moments the stills show:
 * - `checks`: six PRs open, five green and web-app's e2e failing; the agent reads the log.
 * - `merging`: web-app fixed, the first three merged, gateway's going in, the rest waiting on checks.
 * - `landed`: all six merged, every box ticked.
 */
export type Scene = "checks" | "merging" | "landed";

// ------------------------------------------------------------ the thread list

export const THREAD: ThreadRecord = {
  id: THREAD_ID,
  title: "Align every service to the config guideline",
  dir: THREAD_ID,
  provider: "claude",
  folders: REPOS.map(dir),
  worktrees: REPOS.map((r) => worktree(r)),
  createdAt: iso(52 * MINUTE),
  lastActiveAt: iso(10 * SECOND),
  workedMs: 47 * MINUTE,
  context: "docs/config.md in infra is the guideline. Merge order matters: infra provisions the new names first.",
};

const other = (id: string, title: string, repos: string[], hoursAgo: number, more: Partial<ThreadRecord> = {}): ThreadRecord => ({
  id,
  title,
  dir: id,
  provider: "claude",
  folders: repos.map(dir),
  worktrees: repos.map((r) => worktree(r, `feature/${id.slice(2)}`)),
  createdAt: iso(hoursAgo * HOUR + 40 * MINUTE),
  lastActiveAt: iso(hoursAgo * HOUR),
  workedMs: 20 * MINUTE + hoursAgo * 3 * MINUTE,
  ...more,
});

const THREAD_PUSH = other("t-push-retry", "Retry push sends on APNs 429", ["notify-worker"], 0.4, { provider: "codex", needsYou: "Cap the retries at 5 or follow Retry-After?" });
const THREAD_INVOICE = other("t-invoice-pdf", "Invoice PDFs in the customer's locale", ["billing-api", "web-app"], 0.15);
const THREAD_DARK = other("t-dark-mode", "Dark mode for the settings screen", ["mobile-app"], 3);
const THREAD_GO = other("t-go-126", "Move billing-api to Go 1.26", ["billing-api"], 26);
const THREAD_DEPS = other("t-deps", "Weekly dependency bumps", ["web-app", "mobile-app", "gateway"], 70, { pinned: true, provider: "codex" });
const THREAD_RATE = other("t-rate", "Per-tenant rate limits on the gateway", ["gateway"], 50);

const THREADS: ThreadRecord[] = [THREAD, THREAD_PUSH, THREAD_INVOICE, THREAD_DARK, THREAD_GO, THREAD_DEPS, THREAD_RATE];

const git = (change: Partial<ThreadWork>): ThreadWork => ({ changed: 0, added: 0, deleted: 0, ahead: 0, behind: 0, behindBase: 0, conflictFiles: [], base: "main", ...change });

const row = (thread: ThreadRecord, group: ThreadListRow["group"], more: Partial<ThreadListRow> = {}): ThreadListRow => ({
  id: thread.id,
  group,
  working: false,
  waitingOnYou: false,
  questions: 0,
  hasChanges: false,
  merged: false,
  inReview: false,
  status: { kind: "worked", millis: thread.workedMs ?? 0 },
  model: { provider: thread.provider ?? "claude", model: thread.provider === "codex" ? "gpt-5.5" : "sonnet" },
  ...more,
});

// ------------------------------------------------------------ checks and pull requests

const RUNS: Record<Repo, string> = {
  infra: "https://github.com/northwind/infra",
  "billing-api": "https://github.com/northwind/billing-api",
  "notify-worker": "https://github.com/northwind/notify-worker",
  gateway: "https://github.com/northwind/gateway",
  "web-app": "https://github.com/northwind/web-app",
  "mobile-app": "https://github.com/northwind/mobile-app",
};

/** A check that started [startedAgo] ago and took [took] seconds, or is still going. */
const check = (repo: Repo, name: string, state: CiCheck["state"], startedAgo: number, took?: number, more: Partial<CiCheck> = {}): CiCheck => {
  const startedAt = ago(startedAgo);
  return { name, state, url: `${RUNS[repo]}/actions/runs/91${name.length}${repo.length}`, startedAt, ...(took !== undefined ? { finishedAt: startedAt + took * SECOND } : {}), ...more };
};

/** Each repo's checks as they run on the PR: names its own CI gives them. */
const CHECKS: Record<Repo, (state: "passed" | "running" | "failed") => CiCheck[]> = {
  infra: () => [check("infra", "terraform fmt", "passed", 31 * MINUTE, 14), check("infra", "terraform validate", "passed", 31 * MINUTE, 38), check("infra", "plan (staging)", "passed", 31 * MINUTE, 96), check("infra", "tfsec", "passed", 31 * MINUTE, 22)],
  "billing-api": () => [check("billing-api", "lint", "passed", 29 * MINUTE, 41), check("billing-api", "test", "passed", 29 * MINUTE, 188), check("billing-api", "config schema", "passed", 29 * MINUTE, 9), check("billing-api", "docker build", "passed", 29 * MINUTE, 131)],
  "notify-worker": () => [check("notify-worker", "ruff", "passed", 27 * MINUTE, 12), check("notify-worker", "pytest", "passed", 27 * MINUTE, 143), check("notify-worker", "mypy", "passed", 27 * MINUTE, 51)],
  gateway: () => [check("gateway", "clippy", "passed", 25 * MINUTE, 102), check("gateway", "cargo test", "passed", 25 * MINUTE, 247), check("gateway", "config schema", "passed", 25 * MINUTE, 7), check("gateway", "deny", "passed", 25 * MINUTE, 18)],
  "web-app": (state) =>
    state === "failed"
      ? [check("web-app", "lint", "passed", 22 * MINUTE, 36), check("web-app", "typecheck", "passed", 22 * MINUTE, 58), check("web-app", "unit", "passed", 22 * MINUTE, 84), check("web-app", "e2e (chromium)", "failed", 22 * MINUTE, 212), check("web-app", "preview deploy", "skipped", 22 * MINUTE)]
      : state === "running"
        ? [check("web-app", "lint", "passed", 4 * MINUTE, 34), check("web-app", "typecheck", "passed", 4 * MINUTE, 61), check("web-app", "unit", "passed", 4 * MINUTE, 80), check("web-app", "e2e (chromium)", "running", 4 * MINUTE), check("web-app", "preview deploy", "pending", 4 * MINUTE)]
        : [check("web-app", "lint", "passed", 9 * MINUTE, 34), check("web-app", "typecheck", "passed", 9 * MINUTE, 61), check("web-app", "unit", "passed", 9 * MINUTE, 80), check("web-app", "e2e (chromium)", "passed", 9 * MINUTE, 204), check("web-app", "preview deploy", "passed", 9 * MINUTE, 71)],
  "mobile-app": (state) =>
    state === "running"
      ? [check("mobile-app", "lint", "passed", 18 * MINUTE, 29), check("mobile-app", "jest", "passed", 18 * MINUTE, 97), check("mobile-app", "eas build (ios)", "running", 18 * MINUTE), check("mobile-app", "eas build (android)", "passed", 18 * MINUTE, 611)]
      : [check("mobile-app", "lint", "passed", 18 * MINUTE, 29), check("mobile-app", "jest", "passed", 18 * MINUTE, 97), check("mobile-app", "eas build (ios)", "passed", 18 * MINUTE, 744), check("mobile-app", "eas build (android)", "passed", 18 * MINUTE, 611)],
};

const NUMBERS: Record<Repo, number> = { infra: 88, "billing-api": 412, "notify-worker": 57, gateway: 231, "web-app": 1048, "mobile-app": 389 };
const TITLES: Record<Repo, string> = {
  infra: "Provision the guideline's env names and Vault paths",
  "billing-api": "Load config through the validated BILLING_ schema",
  "notify-worker": "Rename env vars to NOTIFY_ and validate at boot",
  gateway: "Read secrets from Vault refs, GATEWAY_ prefix",
  "web-app": "Split public and server env, NEXT_PUBLIC_ only where needed",
  "mobile-app": "Rename build-time env in app.config.ts",
};

type Standing = { state: PullRequest["state"]; checks: "passed" | "running" | "failed"; review?: PullRequest["review"]; updated: number; target?: "passed" | "running" };

/** Where each PR stands in a scene. */
const STANDING: Record<Scene, Record<Repo, Standing>> = {
  checks: {
    infra: { state: "open", checks: "passed", review: "approved", updated: 24 * MINUTE },
    "billing-api": { state: "open", checks: "passed", review: "approved", updated: 22 * MINUTE },
    "notify-worker": { state: "open", checks: "passed", review: "approved", updated: 21 * MINUTE },
    gateway: { state: "open", checks: "passed", review: "approved", updated: 19 * MINUTE },
    "web-app": { state: "open", checks: "failed", review: "reviewRequired", updated: 16 * MINUTE },
    "mobile-app": { state: "open", checks: "running", review: "approved", updated: 14 * MINUTE },
  },
  merging: {
    infra: { state: "merged", checks: "passed", updated: 9 * MINUTE, target: "passed" },
    "billing-api": { state: "merged", checks: "passed", updated: 6 * MINUTE, target: "passed" },
    "notify-worker": { state: "merged", checks: "passed", updated: 3 * MINUTE, target: "running" },
    gateway: { state: "open", checks: "passed", review: "approved", updated: 1 * MINUTE },
    "web-app": { state: "open", checks: "running", review: "approved", updated: 4 * MINUTE },
    "mobile-app": { state: "open", checks: "passed", review: "approved", updated: 14 * MINUTE },
  },
  landed: {
    infra: { state: "merged", checks: "passed", updated: 21 * MINUTE, target: "passed" },
    "billing-api": { state: "merged", checks: "passed", updated: 18 * MINUTE, target: "passed" },
    "notify-worker": { state: "merged", checks: "passed", updated: 15 * MINUTE, target: "passed" },
    gateway: { state: "merged", checks: "passed", updated: 11 * MINUTE, target: "passed" },
    "web-app": { state: "merged", checks: "passed", updated: 5 * MINUTE, target: "passed" },
    "mobile-app": { state: "merged", checks: "passed", updated: 1 * MINUTE, target: "running" },
  },
};

const ciState = (checks: CiCheck[]): CiCheck["state"] =>
  checks.some((c) => c.state === "failed" && !c.allowedToFail) ? "failed" : checks.some((c) => c.state === "running" || c.state === "pending") ? "running" : "passed";

const deployChecks = (repo: Repo, state: "passed" | "running"): CiCheck[] => [check(repo, "deploy (staging)", state, 2 * MINUTE, state === "passed" ? 84 : undefined), check(repo, "smoke", state === "passed" ? "passed" : "pending", 2 * MINUTE, state === "passed" ? 19 : undefined)];

const request = (repo: Repo, scene: Scene): PullRequest => {
  const s = STANDING[scene][repo];
  const checks = CHECKS[repo](s.checks);
  return {
    number: NUMBERS[repo],
    title: TITLES[repo],
    url: `${RUNS[repo]}/pull/${NUMBERS[repo]}`,
    state: s.state,
    draft: false,
    saysMergeRequest: false,
    author: "northwind-dev",
    branch: BRANCH,
    into: "main",
    updatedAt: ago(s.updated),
    checks,
    checksState: ciState(checks),
    ...(s.review ? { review: s.review } : {}),
    ...(s.target ? { targetChecks: deployChecks(repo, s.target), targetChecksState: s.target } : {}),
  };
};

export const pullRequestsOf = (scene: Scene): PullRequestsRepo[] =>
  REPOS.map((repo) => ({ repo, dir: worktree(repo).path, branch: BRANCH, host: "github", note: "none", requests: [request(repo, scene)] }));

const threadCi = (scene: Scene): ThreadCi => {
  const repos = REPOS.filter((r) => STANDING[scene][r].state === "open").map((repo) => {
    const checks = CHECKS[repo](STANDING[scene][repo].checks);
    return { repo, branch: BRANCH, checks, state: ciState(checks) };
  });
  return {
    repos,
    mergeRequests: REPOS.map((repo) => ({ repo, merged: STANDING[scene][repo].state === "merged", saysMergeRequest: false, number: NUMBERS[repo], url: `${RUNS[repo]}/pull/${NUMBERS[repo]}`, into: "main" })),
    state: repos.length === 0 ? "passed" : ciState(repos.flatMap((r) => r.checks)),
  };
};

// ------------------------------------------------------------ the chat

let seq = 0;
const msg = (fields: Partial<ChatMessage> & Pick<ChatMessage, "id" | "kind">): ChatMessage => ({ seq: ++seq, text: "", at: ago(50 * MINUTE), ...fields });

const VERBS: Record<string, string> = { Read: "Read a file", Grep: "Searched the code", Bash: "Ran a command", Edit: "Edited a file", Write: "Wrote a file" };

/** A step [minutesAgo] ago that took [took] seconds, or still runs. */
const step = (id: string, tool: string, detail: string, minutesAgo: number, opts: { took?: number; result?: string; failed?: boolean; running?: boolean; diff?: string; text?: string } = {}): ChatMessage => {
  const at = ago(minutesAgo * MINUTE);
  const done = opts.running ? {} : { result: opts.result ?? "", resultIsError: opts.failed || undefined, resolvedAt: at + (opts.took ?? 1.2) * SECOND };
  return msg({ id, kind: "tool", tool, text: opts.text ?? VERBS[tool] ?? tool, detail, at, diff: opts.diff, ...done });
};

const ASK = [
  "Bring all six services in line with the config guideline in `infra/docs/config.md`: every env var prefixed with its service, no more `APP_` names, secrets read from Vault refs, config validated at boot, `.env.example` current.",
  "",
  "Open a PR in each repo and merge them in order once checks pass: infra first, then billing-api, notify-worker, gateway, web-app and mobile-app. Keep me posted with a checklist.",
].join("\n");

const PLAN_TEXT = [
  "Read the config guideline",
  "Map every env var the six repos read",
  "infra: provision the new names and Vault paths",
  "billing-api, notify-worker, gateway: rename and validate at boot",
  "web-app: split public and server env",
  "mobile-app: rename the build-time env",
  "Run each repo's tests",
  "Open a PR in each repo",
  "Get every PR's checks green",
  "Merge in order: infra → billing-api → notify-worker → gateway → web-app → mobile-app",
  "Retire the old names from Vault",
];

/** The plan's ticks in a scene: how many are done, and whether the next is under way. */
const PLAN_DONE: Record<Scene, number> = { checks: 8, merging: 9, landed: 11 };
const PLAN_ACTIVE: Record<Scene, string> = { checks: "Fixing web-app's e2e check", merging: "Merging gateway (4 of 6)", landed: "" };

const plan = (scene: Scene): ChatTodo[] =>
  PLAN_TEXT.map((text, i) => ({ text, status: i < PLAN_DONE[scene] ? "completed" : i === PLAN_DONE[scene] ? "inProgress" : "pending", ...(i === PLAN_DONE[scene] ? { activeForm: PLAN_ACTIVE[scene] } : {}) }));

const GREP_RESULT = [
  "infra/modules/service/env.tf:14:    APP_DATABASE_URL = var.database_url",
  "billing-api/internal/config/config.go:22:\tdsn := os.Getenv(\"APP_DATABASE_URL\")",
  "billing-api/internal/config/config.go:31:\tkey := os.Getenv(\"STRIPE_KEY\")",
  "notify-worker/notify/settings.py:9:APNS_KEY = os.environ[\"APNS_KEY\"]",
  "gateway/src/config.rs:18:    let jwt = env::var(\"JWT_SECRET\")?;",
  "web-app/src/lib/env.ts:4:  apiUrl: process.env.NEXT_PUBLIC_APP_API_URL,",
  "mobile-app/app.config.ts:12:    apiUrl: process.env.APP_API_URL,",
  "… 40 more in 23 files",
].join("\n");

const CONFIG_GO_DIFF = [
  "@@ -18,18 +18,22 @@ type Config struct {",
  "-func Load() (*Config, error) {",
  "-\tdsn := os.Getenv(\"APP_DATABASE_URL\")",
  "-\tkey := os.Getenv(\"STRIPE_KEY\")",
  "-\treturn &Config{DSN: dsn, StripeKey: key}, nil",
  "+func Load() (*Config, error) {",
  "+\tvar c Config",
  "+\tif err := envconfig.Process(\"BILLING\", &c); err != nil {",
  "+\t\treturn nil, fmt.Errorf(\"config: %w\", err)",
  "+\t}",
  "+\t// BILLING_STRIPE_KEY is a vault:// ref; resolve it before anything dials out.",
  "+\tif err := c.resolveSecrets(vault.Default()); err != nil {",
  "+\t\treturn nil, err",
  "+\t}",
  "+\treturn &c, c.Validate()",
  " }",
].join("\n");

const E2E_DIFF = [
  "@@ -31,9 +31,9 @@ jobs:",
  "       - run: npm run build",
  "         env:",
  "-          NEXT_PUBLIC_APP_API_URL: http://localhost:4010",
  "-          APP_SESSION_SECRET: e2e-only",
  "+          NEXT_PUBLIC_WEB_API_URL: http://localhost:4010",
  "+          WEB_SESSION_SECRET: e2e-only",
  "       - run: npx playwright test --project=chromium",
].join("\n");

const FAILURE_LOG = [
  "web-app #1048 · e2e (chromium) · failed after 3m 32s",
  "",
  "  ✓ signs in with a magic link (2.1s)",
  "  ✘ loads the billing page (30.0s)",
  "",
  "    Error: config: WEB_SESSION_SECRET is required (src/lib/env.ts:18)",
  "    at validateEnv (src/lib/env.ts:18:11)",
  "",
  "  1 failed, 23 passed (3.6m)",
  "Error: Process completed with exit code 1.",
].join("\n");

const PRS_RESULT = [
  "6 pull requests on chore/config-guideline",
  "infra #88          ✓ 4/4 checks   approved",
  "billing-api #412   ✓ 4/4 checks   approved",
  "notify-worker #57  ✓ 3/3 checks   approved",
  "gateway #231       ✓ 4/4 checks   approved",
  "web-app #1048      ✘ e2e (chromium) failed",
  "mobile-app #389    ◷ eas build (ios) running",
].join("\n");

const say = (id: string, minutesAgo: number, text: string) => msg({ id, kind: "assistant", at: ago(minutesAgo * MINUTE), text });

/** Everything up to six PRs open: the reads, the edits across the repos, the tests and the pushes. */
const OPENING: ChatMessage[] = [
  msg({ id: "u-1", kind: "user", at: ago(52 * MINUTE), text: ASK }),
  msg({ id: "th-1", kind: "thinking", at: ago(51.8 * MINUTE), text: "Start from the guideline, then find every env read in each language: os.Getenv in Go, os.environ in Python, env::var in Rust, process.env in the two TypeScript apps, and the Terraform that sets them." }),
  step("s-1", "Read", "infra/docs/config.md", 51.6, { took: 0.3, result: "# Config guideline\n\n1. Prefix every variable with the service: BILLING_, NOTIFY_, GATEWAY_, WEB_, MOBILE_.\n2. Secrets are vault:// refs, never values.\n3. Validate at boot; fail fast with the variable's name.\n4. .env.example lists every variable." }),
  step("s-2", "Grep", "os.Getenv|os.environ|env::var|process.env|APP_ in 6 repos", 51.2, { took: 1.4, result: GREP_RESULT }),
  say("a-1", 50.8, "47 reads across the six repos; 19 names break the guideline and 6 secrets are plain values. infra has to ship first, since it provisions the new names and Vault paths the others will read. I'll keep the checklist below as I go."),
  step("s-3", "Edit", "infra/modules/service/env.tf", 48, { took: 0.2, result: "The file was updated.", diff: "@@ -12,4 +12,4 @@\n   environment = {\n-    APP_DATABASE_URL = var.database_url\n+    BILLING_DATABASE_URL = \"vault://billing/database-url\"\n   }" }),
  step("s-4", "Bash", "terraform -chdir=infra validate", 46, { took: 6.1, result: "Success! The configuration is valid." }),
  step("s-5", "Edit", "billing-api/internal/config/config.go", 44, { took: 0.2, result: "The file was updated.", diff: CONFIG_GO_DIFF }),
  step("s-6", "Bash", "cd billing-api && go test ./...", 42, { took: 38.4, result: "ok  \tnorthwind/billing-api/internal/config\t0.412s\nok  \tnorthwind/billing-api/internal/invoice\t1.208s" }),
  step("s-7", "Edit", "notify-worker/notify/settings.py", 40, { took: 0.2, result: "The file was updated.", diff: "@@ -6,4 +6,6 @@\n-APNS_KEY = os.environ[\"APNS_KEY\"]\n+class Settings(BaseSettings):\n+    model_config = SettingsConfigDict(env_prefix=\"NOTIFY_\")\n+    apns_key: VaultRef" }),
  step("s-8", "Bash", "cd notify-worker && pytest -q", 38, { took: 21.7, result: "........................................ 64 passed in 18.92s" }),
  step("s-9", "Edit", "gateway/src/config.rs", 36, { took: 0.2, result: "The file was updated.", diff: "@@ -16,3 +16,3 @@\n-    let jwt = env::var(\"JWT_SECRET\")?;\n+    let jwt = vault::resolve(&env::var(\"GATEWAY_JWT_SECRET\")?)?;" }),
  step("s-10", "Bash", "cd gateway && cargo test", 34, { took: 74.2, result: "test result: ok. 112 passed; 0 failed; 0 ignored" }),
  step("s-11", "Edit", "web-app/src/lib/env.ts", 32, { took: 0.2, result: "The file was updated.", diff: "@@ -1,6 +1,9 @@\n-  apiUrl: process.env.NEXT_PUBLIC_APP_API_URL,\n+  apiUrl: required(\"NEXT_PUBLIC_WEB_API_URL\"),\n+  // server only: never bundled\n+  sessionSecret: serverOnly(\"WEB_SESSION_SECRET\")," }),
  step("s-12", "Edit", "mobile-app/app.config.ts", 30, { took: 0.2, result: "The file was updated.", diff: "@@ -10,3 +10,3 @@\n-    apiUrl: process.env.APP_API_URL,\n+    apiUrl: process.env.MOBILE_API_URL," }),
  step("s-13", "Bash", "npm test --prefix web-app && npm test --prefix mobile-app", 28, { took: 61.5, result: "Tests: 212 passed, 212 total\nTests: 148 passed, 148 total" }),
  say("a-2", 27, "All six repos pass their tests locally. Pushing `chore/config-guideline` and opening a PR in each."),
  ...REPOS.map((repo, i) => step(`pr-${repo}`, "Bash", `gh pr create -R northwind/${repo} --fill`, 26 - i * 0.5, { took: 3.1, result: `${RUNS[repo]}/pull/${NUMBERS[repo]}` })),
];

/** The checks read back: five green, web-app's e2e failing, and its log. */
const CHECKS_READ: ChatMessage[] = [
  step("c-1", "mcp__commandslate-mcp__pull_requests", "6 repos", 16, { text: "Read the pull requests", took: 1.8, result: PRS_RESULT }),
  say("a-3", 15.6, "Five PRs are green and approved. **web-app #1048** fails `e2e (chromium)`; reading its log before I merge anything."),
  step("c-2", "mcp__commandslate-mcp__pull_request_failures", "web-app #1048", 15.4, { text: "Read the failing checks", took: 2.4, result: FAILURE_LOG }),
];

const CHECKS_FIX: ChatMessage[] = [
  say("a-4", 15, "The e2e workflow still builds with the old names, so the new boot check refuses to start. That's the guideline working; the workflow needs the new names."),
  step("f-1", "Edit", "web-app/.github/workflows/e2e.yml", 14.8, { took: 0.2, result: "The file was updated.", diff: E2E_DIFF }),
  step("f-2", "Bash", "cd web-app && git commit -am 'ci: e2e uses the WEB_ env names' && git push", 14.5, { took: 4.2, result: "To github.com:northwind/web-app.git\n   5c1d2e0..a93f7b4  chore/config-guideline -> chore/config-guideline" }),
];

const MERGES = (upTo: number, minutes: (i: number) => number): ChatMessage[] =>
  REPOS.slice(0, upTo).flatMap((repo, i) => [
    step(`m-${repo}`, "Bash", `gh pr merge ${NUMBERS[repo]} -R northwind/${repo} --squash --delete-branch`, minutes(i), { took: 5.4, result: `✓ Squashed and merged pull request northwind/${repo}#${NUMBERS[repo]} (${TITLES[repo]})` }),
    step(`w-${repo}`, "Bash", `gh run watch -R northwind/${repo} --branch main --exit-status`, minutes(i) - 0.4, { took: 96, result: "✓ main deploy (staging) · smoke passed" }),
  ]);

/** The checklist, kept in the newest stretch of work so it shows open beside what the agent is doing. */
const planStep = (scene: Scene, minutesAgo: number): ChatMessage => msg({ id: "plan", kind: "tool", tool: "TodoWrite", text: "Planned", at: ago(minutesAgo * MINUTE), resolvedAt: ago(minutesAgo * MINUTE), plan: plan(scene) });

const chatOf = (scene: Scene): ChatMessage[] => {
  seq = 0;
  if (scene === "checks") {
    return [
      ...OPENING,
      ...CHECKS_READ,
      planStep(scene, 15.3),
      msg({ id: "th-2", kind: "thinking", at: ago(15.2 * MINUTE), text: "WEB_SESSION_SECRET is required now; the e2e workflow still sets APP_SESSION_SECRET. The app is right, the workflow is stale." }),
      step("f-0", "Read", "web-app/.github/workflows/e2e.yml", 0.2, { running: true }),
    ];
  }
  const fixed = [...OPENING, ...CHECKS_READ, ...CHECKS_FIX, say("a-5", 14, "web-app's checks are running again. Merging in order now: infra first, and I'll watch each one's deploy on main before the next.")];
  if (scene === "merging") {
    return [
      ...fixed,
      planStep(scene, 13.5),
      ...MERGES(3, (i) => 10 - i * 3),
      step("m-gateway", "Bash", `gh pr merge 231 -R northwind/gateway --squash --delete-branch`, 0.3, { running: true }),
    ];
  }
  return [
    ...fixed,
    ...MERGES(6, (i) => 22 - i * 4),
    step("v-1", "Bash", "vault kv metadata delete -mount=northwind app/legacy", 1.6, { took: 1.1, result: "Success! Data deleted (if it existed) at: northwind/metadata/app/legacy" }),
    planStep(scene, 1.2),
    msg({
      id: "a-7",
      kind: "assistant",
      at: ago(1 * MINUTE),
      text: [
        "All six services follow the config guideline, merged in order and live on staging.",
        "",
        "| Repo | PR | Renamed | Secrets to Vault |",
        "| --- | --- | --- | --- |",
        "| infra | #88 | 7 | 6 paths |",
        "| billing-api | #412 | 4 | 2 |",
        "| notify-worker | #57 | 3 | 1 |",
        "| gateway | #231 | 2 | 2 |",
        "| web-app | #1048 | 2 | 1 |",
        "| mobile-app | #389 | 1 | 0 |",
        "",
        "One snag: web-app's e2e workflow still built with the old names, so the new boot check failed it. Fixed in the same PR. The old `app/legacy` Vault path is gone.",
      ].join("\n"),
    }),
  ];
};

// ------------------------------------------------------------ checkouts

const CHANGES: Record<Repo, { added: number; deleted: number }> = {
  infra: { added: 64, deleted: 41 },
  "billing-api": { added: 118, deleted: 37 },
  "notify-worker": { added: 52, deleted: 19 },
  gateway: { added: 44, deleted: 16 },
  "web-app": { added: 71, deleted: 28 },
  "mobile-app": { added: 12, deleted: 9 },
};

const checkoutsOf = (scene: Scene): Checkout[] =>
  REPOS.map((repo) => ({
    folder: dir(repo),
    path: worktree(repo).path,
    worktree: true,
    branch: BRANCH,
    upstream: true,
    ahead: STANDING[scene][repo].state === "merged" ? 0 : repo === "web-app" ? 2 : 1,
    behind: 0,
    changed: 0,
    ...CHANGES[repo],
    base: "main",
    behindBase: 0,
    conflictFiles: [],
  }));

// ------------------------------------------------------------ the window

/** The deck beside the chat: Pull requests in front, Checks, Source Control and Turn diffs behind it. */
const DECK: Layout = { kind: "group", id: "g-stage", tabs: ["prs", "checks", "git", "turns"], active: "prs" };

const totals = Object.values(CHANGES).reduce((sum, c) => ({ added: sum.added + c.added, deleted: sum.deleted + c.deleted }), { added: 0, deleted: 0 });

/** The store for [scene]: the space open on the thread, its rows and its deck. */
export function stageStore(scene: Scene): Partial<State> {
  const working = scene !== "landed";
  const ci = threadCi(scene);
  const rows: ThreadListRow[] = [
    row(THREAD_PUSH, "needsYou", { waitingOnYou: true, status: { kind: "needsYou", text: THREAD_PUSH.needsYou }, model: { provider: "codex", model: "gpt-5.5" } }),
    row(THREAD, working ? "working" : "recent", {
      working,
      hasChanges: true,
      merged: scene === "landed",
      ci,
      status: scene === "landed" ? { kind: "merged" } : { kind: "worked", millis: THREAD.workedMs ?? 0 },
      model: { provider: "claude", model: "sonnet", effort: "high" },
      git: git({ ...totals, ahead: scene === "landed" ? 0 : 6 }),
    }),
    row(THREAD_INVOICE, "working", { working: true, hasChanges: true, git: git({ changed: 4, added: 186, deleted: 22 }) }),
    row(THREAD_DEPS, "pinned", { hasChanges: true, status: { kind: "ready", ahead: 3 }, git: git({ added: 312, deleted: 298, ahead: 3 }) }),
    row(THREAD_DARK, "recent", { hasChanges: true, status: { kind: "ready", ahead: 2 }, git: git({ added: 148, deleted: 61, ahead: 2 }) }),
    row(THREAD_RATE, "withChanges", { hasChanges: true, status: { kind: "behindBase", base: "main" }, git: git({ changed: 2, added: 96, deleted: 14, ahead: 1, behindBase: 5 }) }),
    row(THREAD_GO, "idle", { merged: true, status: { kind: "merged" } }),
  ];
  return {
    status: { ...READY, capabilities: [...(READY.capabilities ?? []), "ci1", "pr1", "work2", "prov1"] },
    machine: SAMPLE_MACHINE,
    workspaces: [NORTHWIND],
    workspacesLoaded: true,
    workspaceDir: WORKSPACE_DIR,
    openWorkspaces: [WORKSPACE_DIR],
    threads: THREADS,
    threadList: rows,
    threadRows: Object.fromEntries(rows.map((r) => [r.id, r])),
    threadWork: Object.fromEntries(rows.flatMap((r) => (r.git ? [[r.id, r.git]] : []))),
    view: "thread",
    threadId: THREAD_ID,
    chat: { threadId: THREAD_ID, provider: "claude", live: true, working, more: false, messages: chatOf(scene) },
    checkouts: checkoutsOf(scene),
    deck: DECK,
    deckHidden: false,
    deckMax: false,
    sidebarOpen: true,
    settings: STILLS_SETTINGS,
    providers: PROVIDERS,
    tuning: { type: "tuning", provider: "claude", model: "sonnet", effort: "high", picked: true },
  };
}

/** What the engine answers in [scene]: the deck's pull requests and checks, and quiet answers for the rest. */
export function stageBridge(scene: Scene): BridgeMock {
  const repos = pullRequestsOf(scene);
  return {
    ask: {
      pullRequests: () => ({ type: "pullRequests", repos }),
      pullRequestLog: () => ({ type: "pullRequestLog", text: FAILURE_LOG }),
      mcpServers: () => ({ type: "mcpServers", servers: [], catalog: [] }),
      providers: () => ({ type: "providers", providers: PROVIDERS }),
      threadTuning: () => ({ type: "tuning", provider: "claude", model: "sonnet", effort: "high", picked: true }),
      resources: () => RESOURCES,
    },
  };
}
