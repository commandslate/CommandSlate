// The shipping stills and recordings (e2e/stills/ship.spec.ts): a whole window
// drawn from this data, with no engine and no agent, so they cost no tokens
// and come out the same every time. Northwind's thread putting invoice PDFs in
// the customer's locale has its work committed in billing-api and web-app.
// It is on Auto + merge (ship1), and the operator types one ask: push,
// get the checks green, answer the review, merge in order and deploy. The
// thread does all of it with no card, then stops at the one dialog every mode
// keeps: Deploy to production. The `guard` moment is the same thread on Push
// guard, its push waiting on the operator's card.
//
// The flow is a list of moments. A still is one moment drawn at rest; the
// recording plays them in order on a clock (`playShip`), and waits at the
// deploy card for the click. Times are relative to the moment each is drawn.
import type {
  ChatMessage,
  CiCheck,
  OperatorConfirmReply,
  PullRequest,
  PullRequestComment,
  PullRequestsRepo,
  ThreadChecksRepo,
  ThreadCi,
  ThreadLanding,
  ThreadListRow,
  ThreadRecord,
  ThreadShip,
  ThreadShippedReply,
  TagPipeline,
} from "../../src/engine/wire.ts";
import type { Layout } from "../../src/renderer/deck/_lib/layout.ts";
import type { State, ThreadWork } from "../../src/renderer/store.ts";
import { emitBridgeEvent, SAMPLE_MACHINE, updateStore, type BridgeMock } from "../mocks/index.ts";
import { READY, RESOURCES } from "../mocks/sampleBoard.ts";
import { PROVIDERS } from "./sidebar.tsx";
import { NORTHWIND, ROOT } from "./stage.ts";

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const ago = (millis: number) => Date.now() - millis;
const iso = (millis: number) => new Date(ago(millis)).toISOString();

const REPOS = ["billing-api", "web-app"] as const;
type Repo = (typeof REPOS)[number];
const dir = (repo: string) => `${ROOT}/${repo}`;

const BRANCH = "feature/invoice-pdf-locale";
export const SHIP_THREAD_ID = "t-invoice-pdf";
const TITLE = "Invoice PDFs in the customer's locale";
const worktree = (repo: string, branch = BRANCH) => ({
  folder: dir(repo).toLowerCase(),
  path: `/Users/sample/.cs/wt/${repo}-1nv0c`,
  branch,
  provenance: "created" as const,
  baseBranch: "main",
});

const AUTO_MERGE: ThreadShip = { mode: "auto", merge: true };

const threadOf = (ship?: ThreadShip): ThreadRecord => ({
  id: SHIP_THREAD_ID,
  title: TITLE,
  dir: SHIP_THREAD_ID,
  provider: "claude",
  folders: REPOS.map(dir),
  worktrees: REPOS.map((r) => worktree(r)),
  createdAt: iso(2 * HOUR),
  lastActiveAt: iso(10 * SECOND),
  workedMs: 38 * MINUTE,
  ...(ship ? { ship } : {}),
});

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

const THREAD_PUSH = other("t-push-retry", "Retry push sends on APNs 429", ["notify-worker"], 0.4, {
  provider: "codex",
  needsYou: "Cap the retries at 5 or follow Retry-After?",
});
const THREAD_CONFIG = other("t-config", "Align every service to the config guideline", ["infra", "gateway"], 1.5, { ship: { mode: "auto", merge: false } });
const THREAD_DARK = other("t-dark-mode", "Dark mode for the settings screen", ["mobile-app"], 3);
const THREAD_DEPS = other("t-deps", "Weekly dependency bumps", ["web-app", "mobile-app", "gateway"], 70, { pinned: true, provider: "codex" });
const THREAD_GO = other("t-go-126", "Move billing-api to Go 1.26", ["billing-api"], 26);

const git = (change: Partial<ThreadWork>): ThreadWork => ({
  changed: 0,
  added: 0,
  deleted: 0,
  ahead: 0,
  behind: 0,
  behindBase: 0,
  conflictFiles: [],
  base: "main",
  ...change,
});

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
  model: {
    provider: thread.provider ?? "claude",
    model: thread.provider === "codex" ? "gpt-5.5" : "sonnet",
  },
  ...more,
});

// ------------------------------------------------------------ the requests

const HOST: Record<Repo, string> = {
  "billing-api": "https://github.com/northwind/billing-api",
  "web-app": "https://github.com/northwind/web-app",
};
const NUMBERS: Record<Repo, number> = { "billing-api": 418, "web-app": 1052 };
const TITLES: Record<Repo, string> = {
  "billing-api": "Render invoice PDFs in the customer's locale",
  "web-app": "Download invoices as PDFs in the account's language",
};
const url = (repo: Repo) => `${HOST[repo]}/pull/${NUMBERS[repo]}`;

/** Where a request stands: not pushed, its checks running, green, merged, or merged with main's deploy green. */
type Stand = "unpushed" | "running" | "passed" | "rerun" | "merged" | "landed";
type Review = PullRequest["review"];

const check = (repo: Repo, name: string, state: CiCheck["state"], startedAgo: number, took?: number): CiCheck => {
  const startedAt = ago(startedAgo);
  return {
    name,
    state,
    url: `${HOST[repo]}/actions/runs/77${name.length}${repo.length}`,
    startedAt,
    ...(took !== undefined ? { finishedAt: startedAt + took * SECOND } : {}),
  };
};

/** Each repo's checks, by name and how long each takes, as its own CI runs them. */
const SUITES: Record<Repo, [string, number][]> = {
  "billing-api": [
    ["lint", 31],
    ["test", 142],
    ["config schema", 8],
    ["docker build", 117],
  ],
  "web-app": [
    ["lint", 28],
    ["typecheck", 54],
    ["unit", 77],
    ["e2e (chromium)", 196],
    ["preview deploy", 64],
  ],
};

/** [done] of a repo's checks passed, the next running, the rest pending; all of them when done is past the end. */
const checksOf = (repo: Repo, done: number, startedAgo = 4 * MINUTE): CiCheck[] =>
  SUITES[repo].map(([name, took], i) => (i < done ? check(repo, name, "passed", startedAgo, took) : check(repo, name, i === done ? "running" : "pending", startedAgo)));

const ciState = (checks: CiCheck[]): CiCheck["state"] =>
  checks.some((c) => c.state === "failed") ? "failed" : checks.some((c) => c.state === "running" || c.state === "pending") ? "running" : "passed";

const mainChecks = (repo: Repo, green: boolean): CiCheck[] => [
  check(repo, "deploy (staging)", green ? "passed" : "running", 90 * SECOND, green ? 71 : undefined),
  check(repo, "smoke", green ? "passed" : "pending", 90 * SECOND, green ? 14 : undefined),
];

type RepoMoment = { stand: Stand; done?: number; review?: Review };

const requestOf = (repo: Repo, m: RepoMoment): PullRequest => {
  const all = SUITES[repo].length;
  const checks = m.stand === "running" || m.stand === "rerun" ? checksOf(repo, m.done ?? 0, m.stand === "rerun" ? 40 * SECOND : 2 * MINUTE) : checksOf(repo, all, 6 * MINUTE);
  const merged = m.stand === "merged" || m.stand === "landed";
  return {
    number: NUMBERS[repo],
    title: TITLES[repo],
    url: url(repo),
    state: merged ? "merged" : "open",
    draft: false,
    saysMergeRequest: false,
    author: "northwind-dev",
    branch: BRANCH,
    into: "main",
    updatedAt: ago(30 * SECOND),
    checks,
    checksState: ciState(checks),
    ...(m.review ? { review: m.review } : {}),
    ...(merged
      ? {
          targetChecks: mainChecks(repo, m.stand === "landed"),
          targetChecksState: m.stand === "landed" ? "passed" : "running",
        }
      : {}),
  };
};

/** How each repo landed on main: the squash commit the merge made, just after the merge step. */
const MAIN_COMMITS: Record<Repo, string> = { "billing-api": "5be19d27a", "web-app": "81ab3d0c4" };
const landings = (release?: number): ThreadLanding[] =>
  REPOS.map((repo) => {
    const tagged = repo === "web-app" && release !== undefined;
    return {
      repo,
      dir: worktree(repo).path,
      in: "main",
      commit: MAIN_COMMITS[repo].slice(0, 7),
      sha: `${MAIN_COMMITS[repo]}e7f20c41d8a9b3`,
      subject: `${TITLES[repo]} (#${NUMBERS[repo]})`,
      at: ago(0.07 * MINUTE),
      tags: tagged ? [TAG] : [],
      ...(tagged ? { pipelines: [releasePipeline(release)] } : {}),
    };
  });

/** The release web-app's main is tagged with once Deploy is clicked, and its pipeline's jobs. */
const VERSION = "4.12.0";
const TAG = `v${VERSION}`;
const RELEASE: [string, number][] = [
  ["build", 41],
  ["upload worker", 12],
  ["migrate d1", 6],
  ["deploy (production)", 9],
  ["smoke (production)", 18],
];
const releaseChecks = (done: number): CiCheck[] =>
  RELEASE.map(([name, took], i) => check("web-app", name, i < done ? "passed" : i === done ? "running" : "pending", 70 * SECOND, i < done ? took : undefined));

/** The tag's pipeline as the Landed card has it, [done] of its jobs finished. */
const releasePipeline = (done: number): TagPipeline => ({ tag: TAG, state: done >= RELEASE.length ? "passed" : "running", jobs: RELEASE.length, done, url: `${HOST["web-app"]}/actions/runs/7741` });

/** The release pipeline the flow has reached: undefined before Deploy is clicked. */
let currentRelease: number | undefined;

/** The Pipelines tab's reading: the release first once it runs, then each pushed repo's branch pipeline, or main's once merged. */
const pipelinesOf = (repos: PullRequestsRepo[], release?: number): ThreadChecksRepo[] => [
  ...(release === undefined
    ? []
    : [
        {
          repo: "web-app",
          branch: TAG,
          dir: worktree("web-app").path,
          note: "none" as const,
          host: "github" as const,
          checks: releaseChecks(release),
          state: ciState(releaseChecks(release)),
        },
      ]),
  ...repos.map((r): ThreadChecksRepo => {
    const pr = r.requests[0];
    const repo = r.repo as Repo;
    if (!pr) return { repo, branch: BRANCH, dir: r.dir, note: "unpushed", checks: [] };
    const merged = pr.state === "merged";
    const checks = merged ? (pr.targetChecks ?? []) : pr.checks;
    return {
      repo,
      branch: merged ? "main" : BRANCH,
      dir: r.dir,
      note: "none",
      host: "github",
      checks,
      state: ciState(checks),
      mergeRequest: { repo, merged, saysMergeRequest: false, number: NUMBERS[repo], url: url(repo), into: "main" },
    };
  }),
];

const reposOf = (prs: Record<Repo, RepoMoment>): PullRequestsRepo[] =>
  REPOS.map((repo) => ({
    repo,
    dir: worktree(repo).path,
    branch: BRANCH,
    host: "github",
    note: prs[repo].stand === "unpushed" ? "unpushed" : "none",
    requests: prs[repo].stand === "unpushed" ? [] : [requestOf(repo, prs[repo])],
  }));

const ciOf = (prs: Record<Repo, RepoMoment>): ThreadCi | undefined => {
  if (REPOS.every((r) => prs[r].stand === "unpushed")) return undefined;
  const open = REPOS.filter((r) => !["merged", "landed", "unpushed"].includes(prs[r].stand));
  const repos = open.map((repo) => {
    const checks = requestOf(repo, prs[repo]).checks;
    return { repo, branch: BRANCH, checks, state: ciState(checks) };
  });
  return {
    repos,
    mergeRequests: REPOS.map((repo) => ({
      repo,
      merged: ["merged", "landed"].includes(prs[repo].stand),
      saysMergeRequest: false,
      number: NUMBERS[repo],
      url: url(repo),
      into: "main",
    })),
    state: repos.length === 0 ? "passed" : ciState(repos.flatMap((r) => r.checks)),
  };
};

/** What Maya said on web-app's request: one line comment and her review. */
export const SHIP_COMMENTS: PullRequestComment[] = [
  {
    author: "maya-okafor",
    at: iso(3 * MINUTE),
    kind: "line",
    path: "src/billing/InvoiceLink.tsx",
    line: 27,
    body: "This opens the PDF in the account's language, but a German customer on an English team account gets an English invoice. The customer's `locale` is on the invoice already; use that, and fall back to the account's.",
  },
  {
    author: "maya-okafor",
    at: iso(3 * MINUTE),
    kind: "review",
    verdict: "changes_requested",
    body: "Looks good otherwise. The locale should be the customer's, not the team's (inline).",
  },
];

/** Jonas's approval on billing-api's request. */
const BILLING_COMMENTS: PullRequestComment[] = [
  {
    author: "jonas-weber",
    at: iso(4 * MINUTE),
    kind: "review",
    verdict: "approved",
    body: "Nice: `message.NewPrinter` handles the grouping and the A4 / Letter pick reads well. Ship it.",
  },
];

// ------------------------------------------------------------ the chat

let seq = 0;
const msg = (fields: Partial<ChatMessage> & Pick<ChatMessage, "id" | "kind">): ChatMessage => ({ seq: ++seq, text: "", at: ago(40 * MINUTE), ...fields });
const VERBS: Record<string, string> = {
  Read: "Read a file",
  Bash: "Ran a command",
  Edit: "Edited a file",
};
const MCP = "mcp__commandslate-mcp__";

/** A step [minutesAgo] ago that took [took] seconds, or still runs. */
const step = (
  id: string,
  tool: string,
  detail: string,
  minutesAgo: number,
  opts: {
    took?: number;
    result?: string;
    running?: boolean;
    diff?: string;
    text?: string;
  } = {},
): ChatMessage => {
  const at = ago(minutesAgo * MINUTE);
  const done = opts.running
    ? {}
    : {
        result: opts.result ?? "",
        resolvedAt: at + (opts.took ?? 1.2) * SECOND,
      };
  return msg({
    id,
    kind: "tool",
    tool,
    text: opts.text ?? VERBS[tool] ?? tool,
    detail,
    at,
    diff: opts.diff,
    ...done,
  });
};
const say = (id: string, minutesAgo: number, text: string) => msg({ id, kind: "assistant", at: ago(minutesAgo * MINUTE), text });

const LOCALE_DIFF = [
  "@@ -14,9 +14,12 @@ func (r *Renderer) Invoice(ctx context.Context, inv *Invoice) ([]byte, error) {",
  "-\tdoc := pdf.New(pdf.A4)",
  '-\tdoc.Text(fmt.Sprintf("Total: %.2f %s", inv.Total, inv.Currency))',
  "+\ttag := language.Make(inv.Customer.Locale)",
  "+\tp := message.NewPrinter(tag)",
  "+\tdoc := pdf.New(paperFor(tag))",
  "+\t// Money and dates as the customer reads them: 1.234,50 € in Berlin, $1,234.50 in Boston.",
  '+\tdoc.Text(p.Sprintf("Total: %v", currency.Symbol(inv.Currency).Amount(inv.Total)))',
].join("\n");

const LINK_DIFF = [
  "@@ -22,8 +22,9 @@ export function InvoiceLink({ invoice }: Props) {",
  "   const { account } = useSession();",
  "-  const locale = account.locale;",
  "+  // The customer's language first; a team account can bill customers in many.",
  "+  const locale = invoice.customer.locale ?? account.locale;",
  "   return (",
  "     <a href={`/api/invoices/${invoice.id}.pdf?locale=${locale}`} download>",
].join("\n");

const OPENING: ChatMessage[] = (() => {
  seq = 0;
  return [
    msg({
      id: "u-0",
      kind: "user",
      at: ago(40 * MINUTE),
      text: "Invoice PDFs should come out in the customer's own locale: money, dates and paper size. billing-api renders them, web-app links to them.",
    }),
    step("o-1", "Read", "billing-api/internal/pdf/render.go", 39, {
      took: 0.3,
    }),
    step("o-2", "Edit", "billing-api/internal/pdf/render.go", 33, {
      took: 0.2,
      result: "The file was updated.",
      diff: LOCALE_DIFF,
    }),
    step("o-3", "Bash", "cd billing-api && go test ./...", 30, {
      took: 41.2,
      result: "ok  \tnorthwind/billing-api/internal/pdf\t0.884s\nok  \tnorthwind/billing-api/internal/invoice\t1.102s",
    }),
    step("o-4", "Edit", "web-app/src/billing/InvoiceLink.tsx", 26, {
      took: 0.2,
      result: "The file was updated.",
      diff: "@@ -22,4 +22,5 @@\n   const { account } = useSession();\n+  const locale = account.locale;\n   return (\n-    <a href={`/api/invoices/${invoice.id}.pdf`} download>\n+    <a href={`/api/invoices/${invoice.id}.pdf?locale=${locale}`} download>",
    }),
    step("o-5", "Bash", "npm test --prefix web-app", 24, {
      took: 33.6,
      result: "Tests: 219 passed, 219 total",
    }),
    step("o-6", "Bash", "git -C billing-api commit -am 'feat(pdf): render invoices in the customer locale' && git -C web-app commit -am 'feat(billing): pass the locale to the invoice PDF'", 22, {
      took: 0.8,
      result: "[feature/invoice-pdf-locale 2c9e1f4] feat(pdf): render invoices in the customer locale\n[feature/invoice-pdf-locale 81ab3d0] feat(billing): pass the locale to the invoice PDF",
    }),
    say("a-0", 21.8, "Committed in both repos: billing-api renders money, dates and paper size in the customer's locale, and web-app asks for it. Tests pass in both. Not pushed yet."),
  ];
})();

/** The ask the recording types: the whole way to production, in one message. */
export const SHIP_ASK = "Ship it: push, open the PRs, get the checks green, deal with any review, merge in order and deploy web-app to production.";

/** The Ask first ask: the same thread, just the push. */
const GUARD_ASK = "Push both and open the PRs.";

const DEPLOY_DETAIL = ["Cloudflare from main at 81ab3d0c4", "In /Users/sample/Developer/Workspaces/northwind/web-app", "Runs: npm run build, then wrangler deploy"];

/** The deploy card: the one dialog every mode keeps. */
export const DEPLOY_CARD: Omit<OperatorConfirmReply, "type"> = {
  requestId: "ship-deploy",
  kind: "deploy",
  by: TITLE,
  title: "Deploy Worker northwind-web 4.12.0 to production?",
  detail: DEPLOY_DETAIL,
};

/** Ask first's card for the same push. */
export const PUSH_CARD: Omit<OperatorConfirmReply, "type"> = {
  requestId: "ship-push",
  kind: "push",
  by: TITLE,
  title: "Push 2 branches and open 2 PRs?",
  detail: [
    "billing-api: pushes feature/invoice-pdf-locale (1 new commit), opens a PR into main",
    "web-app: pushes feature/invoice-pdf-locale (1 new commit), opens a PR into main",
    "Only this thread's branches; never a base, never forced.",
  ],
};

const PUSHED = ["Pushed 2 branches, no card (Auto):", "billing-api  feature/invoice-pdf-locale  2c9e1f4", "web-app      feature/invoice-pdf-locale  81ab3d0"].join("\n");

const OPENED = [`Opened 2 PRs, no card (Auto):`, `billing-api #418  ${url("billing-api")}`, `web-app #1052     ${url("web-app")}`].join("\n");

const MERGED = ["Merged 2 PRs in order, no card (Auto + merge), every check green:", "1. billing-api #418  squashed into main", "2. web-app #1052     squashed into main"].join("\n");

const DONE = [
  "Shipped. Invoice PDFs are live in the customer's locale.",
  "",
  "| Step | billing-api | web-app |",
  "| --- | --- | --- |",
  "| Pushed and opened | #418 | #1052 |",
  "| Checks | 4/4 green | 5/5 green |",
  "| Review | approved | Maya's change made, approved |",
  "| Merged | 1st | 2nd |",
  "| Main | staging deploy + smoke green | staging deploy + smoke green |",
  "| Release | - | tagged v4.12.0, pipeline 5/5 green |",
  "| Production | - | **4.12.0** live at app.northwind.dev |",
  "",
  "The one change from review: the PDF link now uses the **customer's** locale, falling back to the team account's, so a German customer on an English team gets a German invoice.",
].join("\n");

// ------------------------------------------------------------ the moments

/** One moment of the flow: the chat after the opening, where each request stands, and what fires as it is reached. */
export type Moment = {
  name: string;
  /** How long the recording holds it before the next, in ms. */
  hold: number;
  chat: () => ChatMessage[];
  working: boolean;
  prs: Record<Repo, RepoMoment>;
  /** Fired once when the recording reaches it (a toast, a card). */
  fire?: () => void;
  /** The recording stops here until the gate opens: `ask` once the ask is typed (window.__shipGo), `deploy` on the card's click. */
  waits?: "ask" | "deploy";
  /** The thread's row is merged. */
  merged?: boolean;
  /** Its work is on main in both repos: the chat shows the Landed card. */
  landed?: boolean;
  /** Deploy clicked: how many of the v4.12.0 release pipeline's jobs are done. */
  release?: number;
};

const unpushed: Record<Repo, RepoMoment> = {
  "billing-api": { stand: "unpushed" },
  "web-app": { stand: "unpushed" },
};

const userAsk = () => msg({ id: "u-1", kind: "user", at: ago(0.5 * MINUTE), text: SHIP_ASK });
const plan = () => say("a-1", 0.45, "This thread is on **Auto + merge**: pushing, opening the PRs and merging go straight through, with no cards. Pushing both branches now.");
const pushStep = (running = false) =>
  step("p-1", `${MCP}push_branches`, "billing-api, web-app", 0.4, {
    text: running ? "Pushing the branches" : "Pushed the branches",
    took: 2.6,
    result: PUSHED,
    running,
  });
const openStep = (running = false) =>
  step("p-2", `${MCP}open_pull_requests`, "billing-api, web-app", 0.35, {
    text: "Opened the pull requests",
    took: 3.1,
    result: OPENED,
    running,
  });
const watching = () => say("a-2", 0.3, "Opened **billing-api #418** and **web-app #1052**. Watching their checks.");
const readStep = (running = false) =>
  step("r-1", `${MCP}pull_requests`, "2 repos", 0.25, {
    text: running ? "Reading the pull requests" : "Read the pull requests",
    took: 1.8,
    running,
    result: ["billing-api #418  ✓ 4/4 checks  approved", "web-app #1052     ✓ 5/5 checks  changes requested (maya-okafor)"].join("\n"),
  });
const commentsStep = (running = false) =>
  step("r-2", `${MCP}pull_request_comments`, "web-app #1052", 0.22, {
    text: "Read the review comments",
    took: 1.4,
    running,
    result: ["web-app #1052: 2 comment(s) and review(s), oldest first.", "## maya-okafor, on src/billing/InvoiceLink.tsx:27", "## maya-okafor, review: changes requested"].join("\n"),
  });
const reviewSay = () => say("a-3", 0.2, "All green, but Maya asked for a change on web-app: use the **customer's** locale, not the team account's. She's right; fixing it.");
const fixStep = () =>
  step("r-3", "Edit", "web-app/src/billing/InvoiceLink.tsx", 0.18, {
    took: 0.2,
    result: "The file was updated.",
    diff: LINK_DIFF,
  });
const testStep = (running = false) =>
  step("r-4", "Bash", "npm test --prefix web-app -- InvoiceLink", 0.16, {
    took: 9.4,
    running,
    result: "Tests: 14 passed, 14 total",
  });
const repushStep = (running = false) =>
  step("r-5", `${MCP}push_branches`, "web-app", 0.14, {
    text: "Pushed the branches",
    took: 2.2,
    running,
    result: "Pushed web-app feature/invoice-pdf-locale e7d40b2, no card (Auto). Replied to maya-okafor.",
  });
const rerunSay = () => say("a-4", 0.12, "Pushed the fix and replied to Maya. web-app's checks are running again.");
const mergeSay = () => say("a-5", 0.1, "Both green and approved. Merging in order: **billing-api first**, because web-app's link asks it for `?locale=`, then web-app.");
const mergeStep = (running = false) => step("m-1", `${MCP}merge_pull_requests`, "billing-api #418, web-app #1052", 0.08, { text: running ? "Merging in order" : "Merged the pull requests", took: 6.4, running, result: MERGED });
const versionStep = () => step("d-0", "Bash", "git -C web-app show origin/main:package.json | jq -r .version", 0.06, { took: 0.4, result: "4.12.0" });
const landedSay = () =>
  say("a-6", 0.065, "Landed on **main** in both repos, and main's staging deploy and smoke tests are green. Pushed, opened, reviewed and merged without a single card.");
const deploySay = () =>
  say(
    "a-7",
    0.05,
    "web-app's main is **4.12.0**. Production is the one step CommandSlate never takes on its own, in any mode, so the deploy is yours: click **Deploy** on the card and it goes out.",
  );
/** The deploy: waiting on the click, going out (its release pipeline running), or done. */
const deployStep = (stage: "waiting" | "going" | "done") =>
  step("d-1", `${MCP}deploy_production`, stage === "waiting" ? `web-app ${VERSION}, waiting on your click` : `web-app ${VERSION}, tagged ${TAG}`, 0.04, {
    text: stage === "waiting" ? "Deploy to production" : stage === "going" ? "Deploying to production" : "Deployed to production",
    took: 48,
    running: stage !== "done",
    result: `Tagged ${TAG} on main 81ab3d0c4; its release pipeline built, migrated D1 and deployed Worker northwind-web ${VERSION} to https://app.northwind.dev (version 6f2a91c0). Smoke tests green in production.`,
  });
const releaseSay = () => say("a-7b", 0.03, `Deploying. web-app's main is tagged **${TAG}**, and its release pipeline is building, migrating and deploying. Following it in Pipelines.`);
const doneSay = () => say("a-8", 0, DONE);

const opening = () => [...OPENING];

/** The flow, in order. The hold is how long the recording stays on each. */
export const MOMENTS: Moment[] = [
  {
    name: "ready",
    hold: 0,
    working: false,
    prs: unpushed,
    chat: opening,
    waits: "ask",
  },
  {
    name: "asked",
    hold: 1600,
    working: true,
    prs: unpushed,
    chat: () => [...opening(), userAsk(), plan(), pushStep(true)],
  },
  {
    name: "pushed",
    hold: 3400,
    working: true,
    prs: {
      "billing-api": { stand: "running", done: 0 },
      "web-app": { stand: "running", done: 0 },
    },
    chat: () => [...opening(), userAsk(), plan(), pushStep(), openStep(), watching()],
    fire: () => shipped("opened"),
  },
  {
    name: "checks",
    hold: 4800,
    working: true,
    prs: {
      "billing-api": { stand: "running", done: 2, review: "reviewRequired" },
      "web-app": { stand: "running", done: 2, review: "reviewRequired" },
    },
    chat: () => [...opening(), userAsk(), plan(), pushStep(), openStep(), watching(), readStep(true)],
  },
  {
    name: "reviewed",
    hold: 5600,
    working: true,
    prs: {
      "billing-api": { stand: "passed", review: "approved" },
      "web-app": { stand: "passed", review: "changesRequested" },
    },
    chat: () => [...opening(), userAsk(), plan(), pushStep(), openStep(), watching(), readStep(), commentsStep(), reviewSay(), fixStep(), testStep(true)],
  },
  {
    name: "fixed",
    hold: 3000,
    working: true,
    prs: {
      "billing-api": { stand: "passed", review: "approved" },
      "web-app": { stand: "rerun", done: 3, review: "changesRequested" },
    },
    chat: () => [...opening(), userAsk(), plan(), pushStep(), openStep(), watching(), readStep(), commentsStep(), reviewSay(), fixStep(), testStep(), repushStep(), rerunSay()],
  },
  {
    name: "green",
    hold: 2200,
    working: true,
    prs: {
      "billing-api": { stand: "passed", review: "approved" },
      "web-app": { stand: "passed", review: "approved" },
    },
    chat: () => [
      ...opening(),
      userAsk(),
      plan(),
      pushStep(),
      openStep(),
      watching(),
      readStep(),
      commentsStep(),
      reviewSay(),
      fixStep(),
      testStep(),
      repushStep(),
      rerunSay(),
      mergeSay(),
      mergeStep(true),
    ],
  },
  {
    name: "merged",
    hold: 3400,
    working: true,
    merged: true,
    prs: { "billing-api": { stand: "merged" }, "web-app": { stand: "merged" } },
    chat: () => [
      ...opening(),
      userAsk(),
      plan(),
      pushStep(),
      openStep(),
      watching(),
      readStep(),
      commentsStep(),
      reviewSay(),
      fixStep(),
      testStep(),
      repushStep(),
      rerunSay(),
      mergeSay(),
      mergeStep(),
    ],
    fire: () => shipped("merged"),
  },
  {
    name: "landed",
    hold: 4600,
    working: true,
    merged: true,
    landed: true,
    prs: { "billing-api": { stand: "landed" }, "web-app": { stand: "landed" } },
    chat: () => [
      ...opening(),
      userAsk(),
      plan(),
      pushStep(),
      openStep(),
      watching(),
      readStep(),
      commentsStep(),
      reviewSay(),
      fixStep(),
      testStep(),
      repushStep(),
      rerunSay(),
      mergeSay(),
      mergeStep(),
      landedSay(),
    ],
  },
  {
    name: "deploy",
    hold: 2600,
    working: true,
    merged: true,
    landed: true,
    prs: { "billing-api": { stand: "landed" }, "web-app": { stand: "landed" } },
    chat: () => [
      ...opening(),
      userAsk(),
      plan(),
      pushStep(),
      openStep(),
      watching(),
      readStep(),
      commentsStep(),
      reviewSay(),
      fixStep(),
      testStep(),
      repushStep(),
      rerunSay(),
      mergeSay(),
      mergeStep(),
      landedSay(),
      versionStep(),
      deploySay(),
      deployStep("waiting"),
    ],
    fire: () =>
      emitBridgeEvent({
        type: "notice",
        reply: { type: "operatorConfirm", ...DEPLOY_CARD },
      }),
    waits: "deploy",
  },
  ...[1, 2, 3, 4].map(
    (done): Moment => ({
      // Deploy clicked: main tagged v4.12.0, its release pipeline running job by job.
      name: done === 1 ? "release" : `release-${done}`,
      hold: done === 1 ? 3200 : 2000,
      working: true,
      merged: true,
      landed: true,
      release: done,
      prs: { "billing-api": { stand: "landed" }, "web-app": { stand: "landed" } },
      chat: () => [
        ...opening(),
        userAsk(),
        plan(),
        pushStep(),
        openStep(),
        watching(),
        readStep(),
        commentsStep(),
        reviewSay(),
        fixStep(),
        testStep(),
        repushStep(),
        rerunSay(),
        mergeSay(),
        mergeStep(),
        landedSay(),
        versionStep(),
        deploySay(),
        deployStep("going"),
        releaseSay(),
      ],
    }),
  ),
  {
    name: "live",
    hold: 5000,
    working: false,
    merged: true,
    landed: true,
    release: RELEASE.length,
    prs: { "billing-api": { stand: "landed" }, "web-app": { stand: "landed" } },
    chat: () => [
      ...opening(),
      userAsk(),
      plan(),
      pushStep(),
      openStep(),
      watching(),
      readStep(),
      commentsStep(),
      reviewSay(),
      fixStep(),
      testStep(),
      repushStep(),
      rerunSay(),
      mergeSay(),
      mergeStep(),
      landedSay(),
      versionStep(),
      deploySay(),
      deployStep("done"),
      releaseSay(),
      doneSay(),
    ],
  },
];

export type MomentName = (typeof MOMENTS)[number]["name"] | "guard";

const GUARD: Moment = {
  name: "guard",
  hold: 0,
  working: true,
  prs: unpushed,
  chat: () => [
    ...opening(),
    msg({ id: "u-1", kind: "user", at: ago(0.3 * MINUTE), text: GUARD_ASK }),
    say("g-1", 0.25, "This thread is on **Ask first**, so the push waits on your card. Approve it and I'll open both PRs."),
    step("g-2", `${MCP}push_branches`, "billing-api, web-app, waiting on your card", 0.2, { text: "Push the branches", running: true }),
  ],
  fire: () =>
    emitBridgeEvent({
      type: "notice",
      reply: { type: "operatorConfirm", ...PUSH_CARD },
    }),
};

const momentOf = (name: MomentName): Moment => (name === "guard" ? GUARD : MOMENTS.find((m) => m.name === name)!);

/** The toast Auto shows: what it pushed and opened, or merged, with no card. */
function shipped(kind: ThreadShippedReply["kind"]): void {
  const reply: ThreadShippedReply = {
    type: "threadShipped",
    workspaceDir: NORTHWIND.workspaceDir,
    threadId: SHIP_THREAD_ID,
    title: TITLE,
    kind,
    requests: REPOS.map((repo) => ({
      repo,
      url: url(repo),
      number: NUMBERS[repo],
    })),
  };
  emitBridgeEvent({ type: "notice", reply });
}

// ------------------------------------------------------------ the window

/** The deck beside the chat: Pull requests in front, Checks and Source Control behind it. */
const DECK: Layout = {
  kind: "group",
  id: "g-ship",
  tabs: ["prs", "checks", "git"],
  active: "prs",
};

/** The deck's requests as the moment on screen has them; the bridge reads this. */
let current: PullRequestsRepo[] = reposOf(unpushed);

/** The parts of the store that move from moment to moment. */
function movingPart(moment: Moment, ship: ThreadShip | undefined, requestsChanged: number): Partial<State> {
  const thread = threadOf(ship);
  const threads = [thread, THREAD_PUSH, THREAD_CONFIG, THREAD_DARK, THREAD_DEPS, THREAD_GO];
  const ci = ciOf(moment.prs);
  const ahead = moment.merged ? 0 : 2;
  const rows: ThreadListRow[] = [
    row(THREAD_PUSH, "needsYou", {
      waitingOnYou: true,
      status: { kind: "needsYou", text: THREAD_PUSH.needsYou },
      model: { provider: "codex", model: "gpt-5.5" },
    }),
    row(thread, moment.working ? "working" : "recent", {
      working: moment.working,
      hasChanges: true,
      merged: moment.merged === true,
      ...(ci ? { ci } : {}),
      status: moment.merged ? { kind: "merged" } : { kind: "worked", millis: thread.workedMs ?? 0 },
      model: { provider: "claude", model: "sonnet", effort: "high" },
      git: git({ added: 214, deleted: 37, ahead, ...(moment.landed ? { landed: true, landedIn: ["main"], landings: landings(moment.release) } : {}) }),
    }),
    row(THREAD_CONFIG, "recent", {
      hasChanges: true,
      status: { kind: "ready", ahead: 6 },
      git: git({ added: 361, deleted: 150, ahead: 6 }),
    }),
    row(THREAD_DEPS, "pinned", {
      hasChanges: true,
      status: { kind: "ready", ahead: 3 },
      git: git({ added: 312, deleted: 298, ahead: 3 }),
    }),
    row(THREAD_DARK, "recent", {
      hasChanges: true,
      status: { kind: "ready", ahead: 2 },
      git: git({ added: 148, deleted: 61, ahead: 2 }),
    }),
    row(THREAD_GO, "idle", { merged: true, status: { kind: "merged" } }),
  ];
  current = reposOf(moment.prs);
  currentRelease = moment.release;
  return {
    threads,
    threadList: rows,
    threadRows: Object.fromEntries(rows.map((r) => [r.id, r])),
    threadWork: Object.fromEntries(rows.flatMap((r) => (r.git ? [[r.id, r.git]] : []))),
    chat: {
      threadId: SHIP_THREAD_ID,
      provider: "claude",
      live: true,
      working: moment.working,
      more: false,
      messages: moment.chat(),
    },
    checkouts: REPOS.map((repo) => ({
      folder: dir(repo),
      path: worktree(repo).path,
      worktree: true,
      branch: BRANCH,
      upstream: moment.prs[repo].stand !== "unpushed",
      ahead: moment.merged ? 0 : 1,
      behind: 0,
      changed: 0,
      added: repo === "billing-api" ? 142 : 72,
      deleted: repo === "billing-api" ? 29 : 8,
      base: "main",
      behindBase: 0,
      conflictFiles: [],
    })),
    requestsChanged,
  };
}

/** The store for the moment [name], drawn at rest: on Auto + merge, or Ask first for `guard`. */
export function shipStore(name: MomentName): Partial<State> {
  const moment = momentOf(name);
  return {
    status: {
      ...READY,
      capabilities: [...(READY.capabilities ?? []), "ci1", "pr1", "work2", "prov1", "ship1"],
    },
    machine: SAMPLE_MACHINE,
    workspaces: [NORTHWIND],
    workspacesLoaded: true,
    workspaceDir: NORTHWIND.workspaceDir,
    openWorkspaces: [NORTHWIND.workspaceDir],
    view: "thread",
    threadId: SHIP_THREAD_ID,
    deck: DECK,
    deckHidden: false,
    deckMax: false,
    sidebarOpen: true,
    settings: { themeMode: "dark" },
    providers: PROVIDERS,
    tuning: {
      type: "tuning",
      provider: "claude",
      model: "sonnet",
      effort: "high",
      picked: true,
    },
    ...movingPart(moment, name === "guard" ? undefined : AUTO_MERGE, 0),
  };
}

/** Fires what [name] shows on arrival (its toast or card), for a still of it. */
export function shipArrive(name: MomentName): void {
  momentOf(name).fire?.();
}

/** The gates the flow waits on, opened by the typed ask or the deploy card's answer. */
const gates = new Map<string, () => void>();
const open = (gate: string) => {
  const go = gates.get(gate);
  gates.delete(gate);
  go?.();
};

/**
 * What the engine answers: the requests as moment [name] has them (as the
 * played flow has reached, with none), Maya's comments, and the card's answer.
 */
export function shipBridge(name?: MomentName): BridgeMock {
  const still = name ? reposOf(momentOf(name).prs) : null;
  return {
    ask: {
      pullRequests: () => ({ type: "pullRequests", repos: still ?? current }),
      threadChecks: (body) => {
        const all = pipelinesOf(still ?? current, name ? momentOf(name).release : currentRelease);
        const repos = body.repo ? all.filter((r) => r.repo === body.repo) : all;
        return { type: "threadChecks", repos, state: ciState(repos.flatMap((r) => r.checks)) };
      },
      pullRequestComments: (body) => ({
        type: "pullRequestComments",
        comments: body.repo === "web-app" ? SHIP_COMMENTS : BILLING_COMMENTS,
      }),
      answerOperatorConfirm: (body) => {
        if (body.requestId === DEPLOY_CARD.requestId && body.approve) open("deploy");
        return { type: "ok" };
      },
      mcpServers: () => ({ type: "mcpServers", servers: [], catalog: [] }),
      providers: () => ({ type: "providers", providers: PROVIDERS }),
      threadTuning: () => ({
        type: "tuning",
        provider: "claude",
        model: "sonnet",
        effort: "high",
        picked: true,
      }),
      resources: () => RESOURCES,
    },
  };
}

/**
 * Plays the flow from its first moment: each held for its time, the toasts and
 * the deploy card fired as they are reached. Ready waits for the ask
 * (`window.__shipGo("ask")`, once the recording has typed it) and the deploy
 * for the card's click. Each moment's name goes on <body data-ship-moment>
 * for the recording to follow. Returns a stop.
 */
export function playShip(): () => void {
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let changed = 0;
  const show = (at: number) => {
    if (stopped) return;
    const moment = MOMENTS[at]!;
    updateStore(movingPart(moment, AUTO_MERGE, ++changed));
    document.body.dataset.shipMoment = moment.name;
    moment.fire?.();
    const next = () => at + 1 < MOMENTS.length && show(at + 1);
    if (moment.waits) gates.set(moment.waits, () => (timer = setTimeout(next, 300)));
    else timer = setTimeout(next, moment.hold);
  };
  Object.assign(window, { __shipGo: open, __shipAsk: SHIP_ASK });
  // The first moment is the seed; the clock starts once the window has drawn it.
  timer = setTimeout(() => show(0), 300);
  return () => {
    stopped = true;
    if (timer) clearTimeout(timer);
    gates.clear();
  };
}
