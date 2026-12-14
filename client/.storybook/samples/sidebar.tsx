// Neutral sample data for the thread list, the workspace switcher and the
// team: one workspace of three repos with threads in every state the list
// tells apart, a second and third workspace, a team of three and the roles
// a new teammate starts from. Times are relative to the moment the story
// loads, so Recent and "42m" stay true.
import type { Decorator } from "@storybook/react-vite";

import type {
  CiCheck,
  Provider,
  SessionInfo,
  Teammate,
  TeammateChatReply,
  TeammateSettings,
  TeamRole,
  ThreadCi,
  ThreadGroup,
  ThreadListRow,
  ThreadListStatus,
  ThreadRecord,
  Workspace,
} from "../../src/engine/wire.ts";
import type { State, ThreadWork } from "../../src/renderer/store.ts";
import { ANTIGRAVITY } from "../fixtures/antigravity.ts";
import { SAMPLE_MACHINE, SAMPLE_STATUS, type BridgeMock } from "../mocks/index.ts";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const ago = (millis: number) => new Date(Date.now() - millis).toISOString();

export const ROOT = "/Users/sample/Developer/Workspaces/acme";
export const API = `${ROOT}/acme-api`;
export const WEB = `${ROOT}/acme-web`;
export const DOCS = `${ROOT}/acme-docs`;

export const workspaceDir = (name: string) => `/Users/sample/.commandslate/workspaces/${name}`;

export const ACME: Workspace = { name: "acme", label: "Acme", workspaceDir: workspaceDir("acme"), root: ROOT, folders: [API, WEB, DOCS], lastOpened: ago(0) };
/** A workspace's own icon, as the engine sends one: a data URL. */
export const SAMPLE_ICON = `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="14" fill="#1f6feb"/><path d="M18 44 32 16l14 28H36l-4-9-4 9z" fill="#fff"/></svg>')}`;
export const PERSONAL: Workspace = {
  name: "personal",
  label: "Side projects",
  workspaceDir: workspaceDir("personal"),
  root: "/Users/sample/Developer/Workspaces/personal",
  folders: ["/Users/sample/Developer/Workspaces/personal/recipe-box"],
  lastOpened: ago(3 * HOUR),
};
export const CLIENT: Workspace = {
  name: "client-portal",
  label: "client-portal",
  workspaceDir: workspaceDir("client-portal"),
  root: "/Users/sample/Developer/Workspaces/client-portal",
  folders: ["/Users/sample/Developer/Workspaces/client-portal/portal-web", "/Users/sample/Developer/Workspaces/client-portal/portal-api"],
  lastOpened: ago(50 * HOUR),
};

/** Enough spaces that the list runs past the column. */
export const MANY_WORKSPACES: Workspace[] = [ACME, PERSONAL, CLIENT, ...["Billing", "Analytics", "Design system", "Infrastructure"].map((label, at) => ({
  name: label.toLowerCase().replace(/\s+/g, "-"),
  label,
  workspaceDir: workspaceDir(`extra-${at}`),
  root: `/Users/sample/Developer/Workspaces/${label.toLowerCase().replace(/\s+/g, "-")}`,
  folders: [`/Users/sample/Developer/Workspaces/${label.toLowerCase().replace(/\s+/g, "-")}/app`],
  lastOpened: ago((at + 4) * HOUR),
}))];

/** A thread's worktree of [folder] on [branch], cut from main. */
const worktree = (folder: string, branch: string) => ({
  folder: folder.toLowerCase(),
  path: `/Users/sample/.commandslate/worktrees/${branch.replace("/", "-")}`,
  branch,
  provenance: "created" as const,
  baseBranch: "main",
});

export const THREAD_WORKING: ThreadRecord = {
  id: "t-rate-limit",
  title: "Rate limit the public API",
  dir: "t-rate-limit",
  provider: "claude",
  folders: [API],
  worktrees: [worktree(API, "cs/rate-limit")],
  createdAt: ago(5 * HOUR),
  lastActiveAt: ago(2 * MINUTE),
  workedMs: 42 * MINUTE,
  tokens: { "s-1": 182_400 },
  context: "Keep the limits in config, not in code. The mobile app retries on 429.",
};

export const THREAD_NEEDS_YOU: ThreadRecord = {
  id: "t-retry",
  title: "Retry failed webhook deliveries",
  dir: "t-retry",
  provider: "codex",
  folders: [API],
  worktrees: [worktree(API, "cs/webhook-retry")],
  needsYou: "Fixed or exponential backoff for the retries?",
  createdAt: ago(3 * HOUR),
  lastActiveAt: ago(10 * MINUTE),
  workedMs: 18 * MINUTE,
  tokens: { "s-1": 64_000 },
};

export const THREAD_MULTI: ThreadRecord = {
  id: "t-shared-types",
  title: "Share types between web and api",
  dir: "t-shared-types",
  provider: "claude",
  folders: [API, WEB],
  worktrees: [worktree(API, "cs/shared-types"), worktree(WEB, "cs/shared-types-web")],
  createdAt: ago(8 * HOUR),
  lastActiveAt: ago(40 * MINUTE),
  workedMs: 3 * HOUR + 5 * MINUTE,
  tokens: { "s-1": 910_000, "s-2": 240_000 },
};

export const THREAD_PINNED: ThreadRecord = {
  id: "t-docs",
  title: "Getting started guide",
  dir: "t-docs",
  provider: "grok",
  folders: [DOCS],
  pinned: true,
  createdAt: ago(80 * HOUR),
  lastActiveAt: ago(30 * HOUR),
  workedMs: 25 * MINUTE,
};

export const THREAD_CONFLICTS: ThreadRecord = {
  id: "t-sign-in",
  title: "Sign-in page redesign",
  dir: "t-sign-in",
  provider: "claude",
  folders: [WEB],
  worktrees: [worktree(WEB, "cs/sign-in")],
  createdAt: ago(60 * HOUR),
  lastActiveAt: ago(28 * HOUR),
  workedMs: 95 * MINUTE,
  tokens: { "s-1": 420_000 },
};

export const THREAD_LONG: ThreadRecord = {
  id: "t-long",
  title: "Move every background job off the legacy cron runner onto the queue, with retries, dead letters and a dashboard for the operators",
  dir: "t-long",
  provider: "claude",
  folders: [API, WEB, DOCS],
  worktrees: [worktree(API, "cs/queue-migration-with-a-very-long-branch-name"), worktree(WEB, "cs/queue-migration-with-a-very-long-branch-name")],
  createdAt: ago(90 * HOUR),
  lastActiveAt: ago(50 * HOUR),
  workedMs: 11 * HOUR + 47 * MINUTE,
  tokens: { "s-1": 12_400_000 },
};

export const THREAD_IDLE: ThreadRecord = {
  id: "t-idle",
  dir: "t-idle",
  provider: "codex",
  folders: [WEB],
  createdAt: ago(200 * HOUR),
  lastActiveAt: ago(190 * HOUR),
  workedMs: 20_000,
};

export const THREAD_ARCHIVED: ThreadRecord = {
  id: "t-old-logging",
  title: "Structured logging",
  dir: "t-old-logging",
  provider: "claude",
  folders: [API],
  archivedAt: ago(100 * HOUR),
  createdAt: ago(300 * HOUR),
  lastActiveAt: ago(110 * HOUR),
  workedMs: 2 * HOUR,
};

/** An adopted workspace's thread: it has no directory of its own. */
export const THREAD_ADOPTED: ThreadRecord = { ...THREAD_IDLE, id: "t-adopted", title: "Tidy the README", dir: "." };

export const THREADS: ThreadRecord[] = [THREAD_WORKING, THREAD_NEEDS_YOU, THREAD_MULTI, THREAD_PINNED, THREAD_CONFLICTS, THREAD_LONG, THREAD_IDLE, THREAD_ARCHIVED];

/** A coordinator that split its request across six sub-threads on three providers. */
export const THREAD_COORDINATOR: ThreadRecord = {
  id: "t-checkout",
  title: "Rebuild the checkout flow",
  dir: "t-checkout",
  provider: "claude",
  coordinator: true,
  folders: [API, WEB],
  worktrees: [worktree(API, "feature/checkout"), worktree(WEB, "feature/checkout")],
  createdAt: ago(2 * HOUR),
  lastActiveAt: ago(1 * MINUTE),
  workedMs: 12 * MINUTE,
};

const subThread = (id: string, title: string, provider: string, at: number, more: Partial<ThreadRecord> = {}): ThreadRecord => ({
  id,
  title,
  dir: id,
  provider,
  parentId: THREAD_COORDINATOR.id,
  ownWorktrees: true,
  folders: [WEB],
  worktrees: [worktree(WEB, `feature/${id.slice(2)}`)],
  createdAt: ago(2 * HOUR - at * MINUTE),
  lastActiveAt: ago(2 * MINUTE),
  workedMs: 9 * MINUTE,
  ...more,
});

export const SUB_THREADS: ThreadRecord[] = [
  subThread("t-cart-api", "Cart API and its tests", "claude", 1, { folders: [API], worktrees: [worktree(API, "feature/cart-api")] }),
  subThread("t-cart-page", "Cart page", "claude", 2),
  subThread("t-payment-form", "Payment form and validation", "codex", 3, { needsYou: "Which card brands to accept?" }),
  subThread("t-address", "Address autocomplete", "codex", 4),
  subThread("t-receipt", "Receipt email template", "grok", 5),
  subThread("t-checkout-e2e", "End-to-end checkout tests that cover every step of the flow", "grok", 6),
  subThread("t-tax", "Sales tax by region", "antigravity", 7),
];

/**
 * A coordinator Scoper (MATE_SCOPER) started, with sub-threads two levels
 * deep: one of them needs the operator, one was archived alone and stays
 * nested under its open parent.
 */
export const BOT_COORDINATOR: ThreadRecord = {
  ...THREAD_COORDINATOR,
  id: "t-bot-search",
  title: "Search across every project",
  fromTeammate: { id: "m-scoper", name: "Scoper" },
  lastActiveAt: ago(3 * MINUTE),
};

const botSub = (id: string, title: string, parentId: string, at: number, more: Partial<ThreadRecord> = {}): ThreadRecord =>
  subThread(id, title, at % 2 === 0 ? "claude" : "codex", at, { parentId, ...more });

export const BOT_SUB_THREADS: ThreadRecord[] = [
  botSub("t-bot-index", "Search index service", BOT_COORDINATOR.id, 1, { coordinator: true }),
  botSub("t-bot-index-schema", "Index schema and migrations", "t-bot-index", 2),
  botSub("t-bot-index-ranker", "Ranking by recency and match", "t-bot-index", 3, { needsYou: "Boost pinned threads in the ranking?" }),
  botSub("t-bot-ui", "Search box and results list", BOT_COORDINATOR.id, 4),
  botSub("t-bot-spike", "Spike: SQLite FTS5", BOT_COORDINATOR.id, 5, { archivedAt: ago(30 * MINUTE) }),
];

/** An archived coordinator with its archived sub-threads, two levels deep, for the Archive. */
export const ARCHIVED_COORDINATOR: ThreadRecord = { ...THREAD_ARCHIVED, id: "t-old-billing", title: "Billing overhaul", coordinator: true, archivedAt: ago(5 * HOUR) };

export const ARCHIVED_SUB_THREADS: ThreadRecord[] = [
  subThread("t-old-invoices", "Invoice PDFs", "claude", 1, { parentId: ARCHIVED_COORDINATOR.id, archivedAt: ago(5 * HOUR) }),
  subThread("t-old-invoice-fonts", "Embed fonts in the PDFs", "codex", 2, { parentId: "t-old-invoices", archivedAt: ago(5 * HOUR) }),
  subThread("t-old-dunning", "Dunning emails", "grok", 3, { parentId: ARCHIVED_COORDINATOR.id, archivedAt: ago(5 * HOUR) }),
];

/** More archived threads than the archive shows before "Show more". */
export const MANY_ARCHIVED: ThreadRecord[] = Array.from({ length: 34 }, (_, at) => ({
  id: `t-archived-${at}`,
  title: `Archived chore ${at + 1}`,
  dir: `t-archived-${at}`,
  folders: [API],
  archivedAt: ago((at + 1) * 24 * HOUR),
  createdAt: ago((at + 2) * 24 * HOUR),
  lastActiveAt: ago((at + 1) * 24 * HOUR),
}));

const work = (change: Partial<ThreadWork>): ThreadWork => ({ changed: 0, added: 0, deleted: 0, ahead: 0, behind: 0, behindBase: 0, conflictFiles: [], ...change });

export const WORK_CHANGES = work({ changed: 3, added: 248, deleted: 31, ahead: 1, base: "main" });
export const WORK_READY = work({ added: 512, deleted: 96, ahead: 3, base: "main" });
export const WORK_BEHIND = work({ changed: 1, added: 40, deleted: 12, ahead: 2, behind: 1, base: "main", behindBase: 4 });
export const WORK_CONFLICTS = work({ changed: 2, added: 130, deleted: 44, ahead: 5, base: "main", behindBase: 7, conflictFiles: ["src/pages/SignIn.tsx", "src/styles/forms.scss"] });
export const WORK_HUGE = work({ changed: 412, added: 26_480, deleted: 3_204_115, ahead: 38, base: "main" });

const THREAD_WORK: Record<string, ThreadWork> = {
  [THREAD_WORKING.id]: WORK_CHANGES,
  [THREAD_NEEDS_YOU.id]: WORK_BEHIND,
  [THREAD_MULTI.id]: WORK_READY,
  [THREAD_CONFLICTS.id]: WORK_CONFLICTS,
  [THREAD_LONG.id]: WORK_HUGE,
};

const status = (kind: ThreadListStatus["kind"], more: Omit<ThreadListStatus, "kind"> = {}): ThreadListStatus => ({ kind, ...more });

/** A row as the engine's `threadList` gives it for [thread]. */
const listRow = (thread: ThreadRecord, group: ThreadListRow["group"], more: Partial<ThreadListRow> = {}): ThreadListRow => {
  const git = THREAD_WORK[thread.id];
  return {
    id: thread.id,
    group,
    working: false,
    waitingOnYou: false,
    questions: 0,
    hasChanges: !!git && (git.changed > 0 || git.ahead > 0),
    merged: false,
    inReview: false,
    status: status("worked", { millis: thread.workedMs ?? 0 }),
    model: { provider: thread.provider ?? "claude" },
    ...(git ? { git } : {}),
    ...more,
  };
};


const RUN = "https://github.com/acme/acme-api/actions/runs/4410";
const check = (name: string, state: CiCheck["state"], tookSeconds?: number, more: Partial<CiCheck> = {}): CiCheck => {
  const startedAt = Date.now() - 20 * MINUTE;
  return { name, state, url: `${RUN}/job/${name.length}`, startedAt, ...(tookSeconds !== undefined ? { finishedAt: startedAt + tookSeconds * 1000 } : {}), ...more };
};

/** A PR's checks: one failing, one allowed to fail, the rest passed or skipped. */
export const CHECKS_FAILING: CiCheck[] = [
  check("lint", "passed", 41),
  check("test (ubuntu)", "failed", 125),
  check("test (windows)", "passed", 302),
  check("coverage", "failed", 18, { allowedToFail: true }),
  check("deploy preview", "skipped"),
];

/** Checks still on their way. */
export const CHECKS_RUNNING: CiCheck[] = [check("build", "running"), check("test", "pending", undefined, { startedAt: undefined }), check("lint", "passed", 38)];

/** More checks than the card shows. */
export const CHECKS_MANY: CiCheck[] = Array.from({ length: 14 }, (_, i) => check(`matrix (node ${18 + i})`, i === 3 ? "failed" : "passed", 60 + i * 7));

export const PR_OPEN = { repo: "acme-api", merged: false, saysMergeRequest: false, number: 412, url: "https://github.com/acme/acme-api/pull/412", into: "main" };

const CI_FAILING: ThreadCi = { repos: [{ repo: "acme-api", branch: "feature/rate-limit", checks: CHECKS_FAILING, state: "failed" }], mergeRequests: [PR_OPEN], state: "failed" };
const CI_RUNNING: ThreadCi = { repos: [{ repo: "acme-api", branch: "feature/rate-limit", checks: CHECKS_RUNNING, state: "running" }], mergeRequests: [], state: "running" };

/** The list as the engine orders it: Needs you, Working, Pinned, Recent, With changes, Idle, then the archive. */
export const THREAD_ROWS: ThreadListRow[] = [
  listRow(THREAD_NEEDS_YOU, "needsYou", { status: status("needsYou", { text: THREAD_NEEDS_YOU.needsYou }) }),
  listRow(THREAD_WORKING, "working", { working: true, model: { provider: "claude", model: "opus", effort: "high" }, ci: CI_RUNNING }),
  listRow(THREAD_PINNED, "pinned", { ci: CI_FAILING, status: status("ready", { ahead: 2 }) }),
  listRow(THREAD_MULTI, "recent", { merged: true, status: status("ready", { ahead: 3 }) }),
  listRow(THREAD_CONFLICTS, "withChanges", { status: status("conflicts", { base: "main", files: WORK_CONFLICTS.conflictFiles }) }),
  listRow(THREAD_LONG, "withChanges"),
  listRow(THREAD_IDLE, "idle"),
  listRow(THREAD_ARCHIVED, "archived"),
];

/** [rows] as the store keeps them, with each one's git as its work. */
export const listed = (rows: ThreadListRow[]): Pick<State, "threadList" | "threadRows" | "threadWork"> => ({
  threadList: rows,
  threadRows: Object.fromEntries(rows.map((r) => [r.id, r])),
  threadWork: Object.fromEntries(rows.flatMap((r) => (r.git ? [[r.id, r.git]] : []))),
});

/** Every sample row, with [overlaps] (olap1) on [id]'s git as the radar checked them [checkedAgoMs] ago. */
export const withOverlaps = (id: string, overlaps: NonNullable<ThreadWork["overlaps"]>, checkedAgoMs = 40_000): ThreadListRow[] =>
  THREAD_ROWS.map((r) => (r.id === id && r.git ? { ...r, git: { ...r.git, overlaps, overlapsCheckedAt: Date.now() - checkedAgoMs } } : r));

/** The engine's three harnesses, as its `providers` answer gives them. */
export const PROVIDERS: Provider[] = [
  {
    id: "claude",
    name: "Claude Code",
    installed: true,
    takesTurns: true,
    steer: "join",
    models: [
      { id: "opus", name: "Opus", primary: true },
      { id: "sonnet", name: "Sonnet", primary: true },
    ],
    efforts: ["low", "medium", "high"],
    defaultModel: "opus",
    defaultEffort: "medium",
  },
  { id: "codex", name: "Codex", installed: true, takesTurns: true, steer: "native", models: [{ id: "gpt-5.5", name: "GPT-5.5", primary: true }], efforts: ["low", "medium", "high"], defaultModel: "gpt-5.5" },
  { id: "grok", name: "Grok", installed: false, takesTurns: true, steer: "none", models: [{ id: "grok-code", name: "Grok Code", primary: true }], efforts: [], defaultModel: "grok-code" },
  ANTIGRAVITY,
];

export const FACES = {
  tile: { body: "squircle", tone: "dark", eyes: "dot" },
  circle: { body: "circle", tone: "light", eyes: "oval", eyeSize: 0.62, eyeSpacing: 0.4 },
  blob: { body: "blob", tone: "dark", eyes: "arc", eyeHeight: 0.35, fidget: 0.8 },
  square: { body: "roundedSquare", tone: "light", eyes: "tallOval", eyeSize: 0.7, blinkRate: 0.2 },
} satisfies Record<string, Record<string, unknown>>;

export const MATE_SCOPER: Teammate = { id: "m-scoper", name: "Scoper", role: "scoper", hue: 0, face: FACES.tile, provider: "claude", state: "idle" };
export const MATE_REVIEWER: Teammate = {
  id: "m-reviewer",
  name: "Ada",
  role: "reviewer",
  hue: 1,
  face: FACES.circle,
  provider: "claude",
  state: "working",
  caption: "Reading the rate limit diff",
};
export const MATE_TRIAGE: Teammate = {
  id: "m-triage",
  name: "Triage",
  role: "triage",
  hue: 3,
  face: FACES.blob,
  provider: "codex",
  state: "needsYou",
  caption: "Proposed: fix the flaky checkout test",
};
const TEAM: Teammate[] = [MATE_SCOPER, MATE_REVIEWER, MATE_TRIAGE];

export const TEAM_ROLES: TeamRole[] = [
  { key: "scoper", hue: 0, threadStart: "propose", intent: "Turn rough ideas into well-scoped threads.", style: "", mayDo: "", edits: false },
  { key: "reviewer", hue: 1, threadStart: "never", intent: "Read what threads changed and flag what to fix.", style: "Short and specific.", mayDo: "", edits: false },
  { key: "researcher", hue: 5, threadStart: "never", intent: "Dig through code, history, docs and the web.", style: "Cite what you find.", mayDo: "", edits: false },
  { key: "teacher", hue: 6, threadStart: "never", intent: "Walk the operator through how the code works.", style: "", mayDo: "", edits: false },
];

export const REVIEWER_SETTINGS: TeammateSettings = {
  id: MATE_REVIEWER.id,
  name: MATE_REVIEWER.name,
  role: "reviewer",
  hue: 1,
  face: FACES.circle,
  intent: "Read what each thread changed and flag what to fix before it ships.",
  style: "Short and specific; quote the line.",
  mayDo: "",
  providerId: "claude",
  model: "opus",
  effort: "high",
  threadStart: "never",
  edits: false,
};

export const REVIEWER_CHAT: TeammateChatReply = {
  type: "teammateChat",
  workspaceDir: ACME.workspaceDir,
  teammateId: MATE_REVIEWER.id,
  provider: "claude",
  live: true,
  working: false,
  messages: [
    { id: "m1", seq: 1, kind: "user", text: "Can you look over the rate limit thread before I merge it?", at: Date.now() - 20 * MINUTE },
    {
      id: "m2",
      seq: 2,
      kind: "assistant",
      text: "Two things before it merges:\n\n1. `limits.ts` reads the limit once at start, so a config change needs a restart.\n2. The 429 has no `Retry-After` header, and the mobile app waits on it.",
      at: Date.now() - 18 * MINUTE,
    },
  ],
};

/** Ada's chat with the operator, with Codex and Claude Code each holding a chat of their own with her. */
export const REVIEWER_CHAT_WITH_AGENTS: TeammateChatReply = {
  ...REVIEWER_CHAT,
  outsideChats: [
    { agentId: "codex", name: "Codex", working: false, waiting: true },
    { agentId: "claude-code", name: "Claude Code", working: true, waiting: false },
  ],
};

/** Codex's own chat with Ada, as the switch shows it: read-only, one tool use waiting on the operator. */
export const REVIEWER_AGENT_CHAT: TeammateChatReply = {
  type: "teammateChat",
  workspaceDir: ACME.workspaceDir,
  teammateId: MATE_REVIEWER.id,
  outsideAgentId: "codex",
  provider: "claude",
  live: true,
  working: true,
  messages: [
    {
      id: "a1",
      seq: 1,
      kind: "user",
      text: "[Message from Codex, an outside agent working with the developer]\nThe limits thread is green. Is it ready to merge, or does the Retry-After point still stand?",
      at: Date.now() - 6 * MINUTE,
    },
    { id: "a2", seq: 2, kind: "assistant", text: "Let me check the 429 path on the branch first.", at: Date.now() - 5 * MINUTE },
  ],
  approvals: [{ requestId: "rq-a1", tool: "Bash", input: { command: "git diff main -- src/limits.ts", description: "Read the limits change" }, canRemember: true }],
};

/** A chat the engine runs for [thread] in [workspace], which is what makes a workspace read as working. */
export const chatSession = (workspace: Workspace, thread: ThreadRecord): SessionInfo => ({
  sessionId: `s-${thread.id}`,
  key: { boardDir: workspace.workspaceDir, paneId: `chat:${thread.id}:1` },
  pid: 4242,
  running: true,
  bufferedBytes: 0,
  startedAt: ago(5 * MINUTE),
  label: thread.title ?? thread.id,
  attached: false,
  kind: "pipe",
});

/** Pins, merging a branch, writing the team and Insights: everything the thread list offers. */
export const SIDEBAR_STATUS = { ...SAMPLE_STATUS, capabilities: ["thr2", "tmrg2", "teamw1", "ins1", "wsicon1", "wtm4"] };

/** A thread in another space, for its section of the space list. */
const elsewhere = (id: string, title: string, folder: string, hoursAgo: number, extra: Partial<ThreadRecord> = {}): ThreadRecord => ({
  id,
  title,
  dir: id,
  provider: "claude",
  folders: [folder],
  createdAt: ago((hoursAgo + 2) * HOUR),
  lastActiveAt: ago(hoursAgo * HOUR),
  ...extra,
});

/** The other spaces' threads, as `spaceThreads` holds them. */
export const SPACE_THREADS: Record<string, ThreadRecord[]> = {
  [PERSONAL.workspaceDir]: [
    elsewhere("t-recipe-search", "Search recipes by ingredient", PERSONAL.folders[0]!, 4, { needsYou: "Metric or imperial units?" }),
    elsewhere("t-recipe-print", "Print view for a recipe card", PERSONAL.folders[0]!, 30, { provider: "codex" }),
  ],
  [CLIENT.workspaceDir]: [
    elsewhere("t-portal-sso", "SSO sign-in for portal users", CLIENT.folders[0]!, 1),
    elsewhere("t-portal-invoices", "Invoice export to CSV", CLIENT.folders[1]!, 20),
    elsewhere("t-portal-rate", "Rate limit the public API", CLIENT.folders[1]!, 60, { provider: "codex" }),
    // A coordinator whose sub-thread, a level down, waits: Elsewhere nests the path to it under the coordinator.
    elsewhere("t-portal-reports", "Usage reports", CLIENT.folders[1]!, 2, { coordinator: true }),
    elsewhere("t-portal-reports-api", "Reports API", CLIENT.folders[1]!, 2, { parentId: "t-portal-reports" }),
    elsewhere("t-portal-reports-csv", "CSV download", CLIENT.folders[1]!, 2, { parentId: "t-portal-reports-api", needsYou: "Include deleted users?" }),
  ],
};

/** The other spaces' teammates, as `spaceTeams` holds them. */
export const SPACE_TEAMS: Record<string, Teammate[]> = {
  [CLIENT.workspaceDir]: [
    { ...MATE_REVIEWER, id: "tm-portal-reviewer", name: "Juno", state: "working", caption: "Reviewing the SSO change" },
    { ...MATE_SCOPER, id: "tm-portal-scoper", name: "Scoper", state: "idle" },
  ],
};

/** The store with Acme open, its threads, their work, and the team. */
export const sidebarStore = (extra: Partial<State> = {}): Partial<State> => ({
  status: SIDEBAR_STATUS,
  machine: SAMPLE_MACHINE,
  workspaces: [ACME, PERSONAL, CLIENT],
  workspacesLoaded: true,
  workspaceDir: ACME.workspaceDir,
  openWorkspaces: [ACME.workspaceDir, PERSONAL.workspaceDir],
  workingWorkspaces: [CLIENT.workspaceDir],
  spaceThreads: SPACE_THREADS,
  spaceTeams: SPACE_TEAMS,
  threads: THREADS,
  ...listed(THREAD_ROWS),
  providers: PROVIDERS,
  team: TEAM,
  view: "projects",
  ...extra,
});

/** A row drawn at the thread list's own width, on its own fill. */
/** The sidebar's engine with the operator's own thread groups (tgrp1). */
export const GROUPS_STATUS = { ...SIDEBAR_STATUS, capabilities: [...SIDEBAR_STATUS.capabilities, "tgrp1"] };

/** Acme's groups: Current holds the thread on a turn and the one that needs you, Upcoming two quiet ones. */
export const SAMPLE_GROUPS: ThreadGroup[] = [
  { id: "g-current", name: "Current", threadIds: [THREAD_WORKING.id, THREAD_NEEDS_YOU.id] },
  { id: "g-upcoming", name: "Upcoming", threadIds: [THREAD_LONG.id, THREAD_IDLE.id] },
];

/**
 * A stand-in for the engine's thread groups, kept in memory from [start]: each
 * tgrp1 write answers as the engine does (a thread in one group at most,
 * deleting a group ungroups its threads), so a story's drags and menus move them.
 */
export function groupsEngine(start: ThreadGroup[] = []): NonNullable<BridgeMock["ask"]> {
  let groups = start.map((g) => ({ ...g, threadIds: [...g.threadIds] }));
  let made = 0;
  const reply = (created?: string) => ({ type: "threadGroups" as const, groups, ...(created ? { created } : {}) });
  const without = (id: string) => groups.map((g) => ({ ...g, threadIds: g.threadIds.filter((t) => t !== id) }));
  let threadsMade = 0;
  return {
    threadGroups: () => reply(),
    // The empty thread New thread makes; the list's threads stay the sample's.
    createThread: (body) => ({
      type: "thread" as const,
      workspaceDir: body.workspaceDir,
      thread: { ...THREAD_IDLE, id: `t-made-${++threadsMade}`, title: body.title, provisionalTitle: body.provisionalTitle },
    }),
    createThreadGroup: (body) => {
      const id = `g-made-${++made}`;
      groups = [...(body.threadId ? without(body.threadId) : groups), { id, name: body.name.trim(), threadIds: body.threadId ? [body.threadId] : [] }];
      return reply(id);
    },
    renameThreadGroup: (body) => ((groups = groups.map((g) => (g.id === body.groupId ? { ...g, name: body.name.trim() } : g))), reply()),
    deleteThreadGroup: (body) => ((groups = groups.filter((g) => g.id !== body.groupId)), reply()),
    moveThreadGroup: (body) => {
      const moved = groups.find((g) => g.id === body.groupId);
      if (!moved) return reply();
      const rest = groups.filter((g) => g !== moved);
      groups = [...rest.slice(0, body.index), moved, ...rest.slice(body.index)];
      return reply();
    },
    setThreadGroup: (body) => {
      groups = without(body.threadId).map((g) => (g.id === body.groupId ? { ...g, threadIds: [...g.threadIds, body.threadId] } : g));
      return reply();
    },
  };
}

/** The sidebar's engine with threads that have no project (home1). */
export const HOME_STATUS = { ...SIDEBAR_STATUS, capabilities: [...SIDEBAR_STATUS.capabilities, "home1"] };

/** The Threads home, as the engine lists it once the first thread with no project was started. */
export const THREADS_HOME: Workspace = {
  name: "Threads (no project)",
  label: "Threads",
  workspaceDir: workspaceDir("threads-no-project"),
  root: "/Users/sample/.commandslate/threads-home",
  folders: [],
  threadsHome: true,
};

/** Plain chats with no project: one on a turn, one waiting on you, one quiet. */
export const HOME_THREADS: ThreadRecord[] = [
  { id: "t-chat-regex", title: "Explain this regex", dir: "t-chat-regex", provider: "claude", createdAt: ago(20 * MINUTE), lastActiveAt: ago(1 * MINUTE) },
  { id: "t-chat-trip", title: "Plan the offsite agenda", dir: "t-chat-trip", provider: "codex", needsYou: "Two days or three?", createdAt: ago(3 * HOUR), lastActiveAt: ago(40 * MINUTE) },
  { id: "t-chat-sketch", title: "Sketch a CLI for invoices", dir: "t-chat-sketch", provider: "claude", createdAt: ago(26 * HOUR), lastActiveAt: ago(25 * HOUR) },
];

/** The store with Acme open and the Threads home holding [threads]; with no home yet when [home] is false. */
export const homeStore = (threads: ThreadRecord[] = HOME_THREADS, home = true, extra: Partial<State> = {}): Partial<State> =>
  sidebarStore({
    status: HOME_STATUS,
    workspaces: home ? [ACME, PERSONAL, CLIENT, THREADS_HOME] : [ACME, PERSONAL, CLIENT],
    spaceThreads: home ? { ...SPACE_THREADS, [THREADS_HOME.workspaceDir]: threads } : SPACE_THREADS,
    spaceWorking: home ? { [THREADS_HOME.workspaceDir]: ["t-chat-regex"] } : {},
    ...extra,
  });

export const inThreadList: Decorator = (Story) => (
  <div style={{ width: 296, padding: "var(--cs-space-sm)", background: "var(--cs-panel-list)", borderRadius: "var(--cs-radius-lg)" }}>
    <Story />
  </div>
);
