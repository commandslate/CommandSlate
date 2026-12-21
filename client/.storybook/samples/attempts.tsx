// One task tried on three agents at once (try1), for the compare view's,
// the sidebar's and the model picker's stories: the attempts' records and
// list rows, and the engine answers the compare view reads (each attempt's
// checkout, its files through git, and Insights' cost). Neutral data.
import type { Checkout, InsightsThread, ThreadListRow, ThreadRecord } from "../../src/engine/wire.ts";
import type { State } from "../../src/renderer/store.ts";
import type { BridgeMock } from "../mocks/index.ts";
import { listed, sidebarStore, THREAD_ROWS, THREADS, WEB } from "./sidebar.tsx";

const MINUTE = 60_000;
const ago = (millis: number) => new Date(Date.now() - millis).toISOString();

export const ATTEMPT_GROUP = "ag-sample";
const TITLE = "Add a dark mode toggle to settings";
export const ATTEMPT_BRIEF = "Add a dark mode toggle to settings. Follow the system until it is changed, and remember the choice.";

const attempt = (id: string, provider: string, startedAgo: number, more: Partial<ThreadRecord> = {}): ThreadRecord => ({
  id,
  title: TITLE,
  dir: id,
  provider,
  folders: [WEB],
  worktrees: [{ folder: WEB, path: `/wt/${id}`, branch: `feature/dark-mode-${provider}` } as never],
  attemptGroup: ATTEMPT_GROUP,
  createdAt: ago(startedAgo),
  lastActiveAt: ago(2 * MINUTE),
  workedMs: 12 * MINUTE,
  ...more,
});

export const ATTEMPT_CLAUDE = attempt("t-dark-claude", "claude", 40 * MINUTE + 3, { finished: "Added the toggle and a useTheme hook; the theme is kept in localStorage and follows the system until changed. Tests pass." });
export const ATTEMPT_CODEX = attempt("t-dark-codex", "codex", 40 * MINUTE + 2, { finished: "Toggle added in Settings > Appearance." });
export const ATTEMPT_SONNET = attempt("t-dark-sonnet", "claude", 40 * MINUTE + 1);
export const ATTEMPTS = [ATTEMPT_CLAUDE, ATTEMPT_CODEX, ATTEMPT_SONNET];

/** The thread whose chat asked for them, and the attempts as its own. */
export const ATTEMPT_ROOT: ThreadRecord = { id: "t-settings", title: "Plan the settings page", dir: "t-settings", provider: "claude", folders: [WEB], worktrees: [{ folder: WEB, path: "/wt/t-settings", branch: "cs/settings-page" } as never], createdAt: ago(90 * MINUTE), lastActiveAt: ago(MINUTE) };
export const ASKED_ATTEMPTS = [ATTEMPT_ROOT, ...ATTEMPTS.map((a) => ({ ...a, attemptRoot: ATTEMPT_ROOT.id }))];

const row = (thread: ThreadRecord, more: Partial<ThreadListRow>): ThreadListRow => ({
  id: thread.id,
  group: "recent",
  working: false,
  waitingOnYou: false,
  questions: 0,
  hasChanges: true,
  merged: false,
  inReview: false,
  status: { kind: "ready", ahead: 2 },
  model: { provider: thread.provider ?? "claude" },
  ...more,
});

const ci = (state: "passed" | "failed" | "running") => ({ repos: [{ repo: "acme-web", branch: "feature/dark-mode", checks: [], state }], mergeRequests: [], state });

/** Every attempt stopped: Opus finished with passing checks, Codex with failing ones, Sonnet with nothing committed. */
const git = (changed: number, added: number, deleted: number, ahead: number) => ({ changed, added, deleted, ahead, behind: 0, behindBase: 0, conflictFiles: [] });

export const ATTEMPT_ROWS: ThreadListRow[] = [
  row(ATTEMPT_CLAUDE, { model: { provider: "claude", model: "opus" }, git: git(0, 148, 12, 3), ci: ci("passed") }),
  row(ATTEMPT_CODEX, { model: { provider: "codex", model: "gpt-5.5" }, git: git(0, 61, 4, 1), ci: ci("failed") }),
  row(ATTEMPT_SONNET, { model: { provider: "claude", model: "sonnet" }, git: git(2, 0, 0, 0), status: { kind: "worked", millis: 9 * MINUTE } }),
];

/** Two attempts still at work, the third stopped. */
export const ATTEMPT_ROWS_WORKING: ThreadListRow[] = ATTEMPT_ROWS.map((r, i) => (i < 2 ? { ...r, working: true, group: "working", ci: undefined } : r));

/** The sidebar's sample space with the task's three attempts in it. */
export const attemptsStore = (rows: ThreadListRow[] = ATTEMPT_ROWS, extra: Partial<State> = {}): Partial<State> =>
  sidebarStore({
    status: { state: "ready", dataDir: "/Users/sample/.commandslate", engineVersion: "0.0.0", capabilities: ["try1", "tlist1", "name1", "tsetup1"] },
    threads: [...ATTEMPTS, ...THREADS],
    ...listed([...rows, ...THREAD_ROWS]),
    ...extra,
  });

/** Each attempt's files, as git would list them against its base. */
const FILES: Record<string, [string, number, number][]> = {
  [ATTEMPT_CLAUDE.id]: [
    ["src/settings/Appearance.tsx", 64, 8],
    ["src/theme/useTheme.ts", 52, 0],
    ["src/theme/tokens.css", 24, 4],
    ["src/theme/useTheme.test.ts", 8, 0],
  ],
  [ATTEMPT_CODEX.id]: [
    ["src/settings/Appearance.tsx", 41, 4],
    ["src/App.tsx", 20, 0],
  ],
  [ATTEMPT_SONNET.id]: [["src/settings/Appearance.tsx", 12, 0]],
};

const out = (stdout: string, exitCode = 0) => ({ type: "gitOutput" as const, exitCode, stdout: btoa(stdout), stderr: "", inProcess: true });

/** The engine answers the compare view reads. */
export const compareAsks: BridgeMock["ask"] = {
  readThreadChat: ({ workspaceDir, threadId }) => ({
    type: "threadChat",
    workspaceDir,
    threadId,
    provider: "claude",
    live: false,
    working: false,
    more: false,
    messages: [{ id: "b1", seq: 1, kind: "user", text: ATTEMPT_BRIEF, at: Date.now() - 40 * MINUTE }],
  }),
  threadGit: ({ threadId }) => ({
    type: "threadGit",
    threadId: threadId ?? "",
    checkouts: [{ folder: WEB, name: "acme-web", path: `/wt/${threadId}`, worktree: true, branch: "feature/dark-mode", upstream: false, ahead: 0, behind: 0, changed: 0, base: "main" } satisfies Checkout],
  }),
  gitRead: ({ dir, args }) => {
    const files = FILES[dir.replace("/wt/", "")] ?? [];
    if (args[0] === "merge-base") return out("abc123\n");
    if (args[0] === "rev-list") return out("2\n");
    if (args[0] === "status") return out("");
    if (args[0] === "diff" && args.includes("--name-status")) return out(files.map(([p]) => `M\t${p}`).join("\n"));
    if (args[0] === "diff" && args.includes("--numstat")) return out(files.map(([p, a, d]) => `${a}\t${d}\t${p}`).join("\n"));
    return out("", 1);
  },
  insights: () => ({
    type: "insights",
    threads: [
      { id: ATTEMPT_CLAUDE.id, costUsd: 1.84, inputTokens: 210_000, outputTokens: 18_000, cacheWriteTokens: 0 },
      { id: ATTEMPT_CODEX.id, costUsd: null, inputTokens: 150_000, outputTokens: 9_000, cacheWriteTokens: 0 },
      { id: ATTEMPT_SONNET.id, costUsd: 0.61, inputTokens: 90_000, outputTokens: 6_000, cacheWriteTokens: 0 },
    ] as InsightsThread[],
  }),
  keepAttempt: ({ threadId }) => ({ type: "thread", workspaceDir: "/acme", thread: { ...ATTEMPTS.find((a) => a.id === threadId)!, attemptGroup: undefined } }),
};
