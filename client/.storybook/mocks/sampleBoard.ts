// A sample workspace for the shell, terminal, search and thread stories: one
// workspace of three repos, a few threads, their sessions and checkouts, and
// the engine answers that go with them. Neutral data, nothing real.
import type { Checkout, ChatMessage, HarnessUsage, ResourcesReply, SessionInfo, ThreadRecord, Workspace } from "../../src/engine/wire.ts";
import type { EngineStatus } from "../../src/shared/bridge.ts";
import type { Chat, State } from "../../src/renderer/store.ts";
import type { AskHandler } from "./bridge.ts";
import { emitBridgeEvent, SAMPLE_MACHINE } from "./bridge.ts";

export const SAMPLE_ROOT = "/Users/sample/Workspaces/acme";
export const SAMPLE_DIR = "/Users/sample/.commandslate/workspaces/acme-1a2b3c4d";
export const API = `${SAMPLE_ROOT}/acme-api`;
export const WEB = `${SAMPLE_ROOT}/acme-web`;
export const DOCS = `${SAMPLE_ROOT}/acme-docs`;

/** Every capability the shell's parts check for, so each shows as it does on a current engine. */
export const READY: EngineStatus = {
  state: "ready",
  dataDir: "/Users/sample/.commandslate",
  engineVersion: "0.1.1",
  capabilities: ["thr2", "res1", "usage1", "run1", "wt1", "mcp1", "slash2", "diag1", "acct1", "wset1"],
};

export const WORKSPACE: Workspace = { name: "acme", label: "Acme", workspaceDir: SAMPLE_DIR, root: SAMPLE_ROOT, folders: [API, WEB, DOCS] };

const at = (minutesAgo: number) => new Date(Date.UTC(2026, 10, 20, 12, 0) - minutesAgo * 60_000).toISOString();

export const THREADS: ThreadRecord[] = [
  { id: "t-rate", title: "Add rate limiting to the public API", provider: "claude", folders: [API], createdAt: at(300), lastActiveAt: at(4) },
  { id: "t-docs", title: "Write the onboarding guide", provider: "codex", folders: [DOCS, WEB], createdAt: at(900), lastActiveAt: at(60), needsYou: "Pick a tone for the intro" },
  { id: "t-css", title: "Tidy the settings page layout", provider: "claude", folders: [WEB], createdAt: at(2000), lastActiveAt: at(1500), pinned: true },
  { id: "t-old", title: "Drop the legacy auth endpoint", provider: "claude", folders: [API], createdAt: at(9000), archivedAt: at(8000) },
];

const session = (sessionId: string, paneId: string, label: string, more: Partial<SessionInfo> = {}): SessionInfo => ({
  sessionId,
  key: { boardDir: SAMPLE_DIR, paneId },
  pid: 40000 + sessionId.length,
  running: true,
  bufferedBytes: 0,
  startedAt: at(30),
  label,
  attached: true,
  kind: "pty",
  ...more,
});

export const SESSIONS: SessionInfo[] = [
  session("s-zsh", "term:1", "zsh", { cwd: API }),
  session("s-dev", "term:2", "npm run dev", { cwd: WEB }),
  session("s-test", "term:3", "cargo test", { cwd: API, running: false, exitCode: 101 }),
  session("s-chat", "chat:t-rate:1", "claude", { kind: "pipe" }),
];

export const CHECKOUTS: Checkout[] = [
  { folder: API, path: `${API}/.worktrees/t-rate`, worktree: true, branch: "cs/rate-limiting", upstream: true, ahead: 3, behind: 0, changed: 2, added: 184, deleted: 22, base: "main", behindBase: 0, conflictFiles: [] },
];

export const MESSAGES: ChatMessage[] = [
  { id: "m1", seq: 1, kind: "user", text: "Add a per-key rate limit to the public API: 100 requests a minute, with a Retry-After header.", at: Date.UTC(2026, 10, 20, 11, 50) },
  { id: "m2", seq: 2, kind: "assistant", text: "I'll add a token bucket in `src/middleware/rate_limit.rs` and wire it in front of the public routes.", at: Date.UTC(2026, 10, 20, 11, 51) },
  { id: "m3", seq: 3, kind: "tool", text: "Read src/routes/mod.rs", tool: "Read", at: Date.UTC(2026, 10, 20, 11, 51), resolvedAt: Date.UTC(2026, 10, 20, 11, 51) },
  { id: "m4", seq: 4, kind: "assistant", text: "Done. Requests over the limit now answer 429 with `Retry-After`, and the limit is read from `RATE_LIMIT_PER_MINUTE`.", at: Date.UTC(2026, 10, 20, 11, 56) },
];

export const CHAT: Chat = { threadId: "t-rate", provider: "claude", live: true, working: false, more: false, messages: MESSAGES };

/** A board with the workspace open and a thread picked: what most of the shell's stories start from. */
export const BOARD: Partial<State> = {
  status: READY,
  machine: SAMPLE_MACHINE,
  workspaces: [WORKSPACE],
  workspacesLoaded: true,
  workspaceDir: SAMPLE_DIR,
  openWorkspaces: [SAMPLE_DIR],
  threads: THREADS,
  sessions: SESSIONS,
  view: "thread",
  threadId: "t-rate",
  chat: CHAT,
  checkouts: CHECKOUTS,
};

/** Each signed-in harness's plan use, as `harnessUsage` answers it: one calm, one near its limit, one with no figure. */
export const HARNESS_USAGE: HarnessUsage[] = [
  { provider: "claude", name: "Claude Code", known: true, percent: 42, windowLabel: "5-hour", windowMinutes: 300, resetText: "Resets at 3:00 pm", windows: [], readAtMs: Date.UTC(2026, 10, 27, 9) },
  { provider: "codex", name: "Codex", known: true, percent: 78, windowLabel: "Weekly", windowMinutes: 10080, resetText: "Resets Monday", windows: [], readAtMs: Date.UTC(2026, 10, 27, 9) },
  { provider: "grok", name: "Grok", known: false, unknown: "grokNoData", windows: [], readAtMs: Date.UTC(2026, 10, 27, 9) },
  { provider: "antigravity", name: "Google Antigravity", known: false, windows: [], readAtMs: Date.UTC(2026, 10, 27, 9) },
];

const MB = 1024 * 1024;

/** What the app and what it runs cost, as `resources` answers once it has a baseline. */
export const RESOURCES: ResourcesReply = {
  type: "resources",
  cores: 10,
  measuring: false,
  groups: [
    {
      id: "app",
      kind: "app",
      title: "CommandSlate",
      processes: [
        { pid: 1, name: "CommandSlate", cpuPercent: 3.2, memoryBytes: 212 * MB, depth: 0 },
        { pid: 2, name: "CommandSlate Helper (Renderer)", cpuPercent: 6.8, memoryBytes: 388 * MB, depth: 1 },
        { pid: 3, name: "CommandSlate Helper (GPU)", cpuPercent: 1.1, memoryBytes: 96 * MB, depth: 1 },
      ],
    },
    {
      id: "chat:t-rate",
      kind: "owned",
      title: "claude",
      ownerKind: "agent",
      threadId: "t-rate",
      processes: [
        { pid: 410, name: "claude", cpuPercent: 12.4, memoryBytes: 304 * MB, depth: 0 },
        { pid: 412, name: "cargo", cpuPercent: 48.0, memoryBytes: 640 * MB, depth: 1 },
        { pid: 418, name: "rustc", cpuPercent: 92.5, memoryBytes: 1180 * MB, depth: 2 },
      ],
    },
    {
      id: "term:s-dev",
      kind: "owned",
      title: "npm run dev",
      ownerKind: "terminal",
      processes: [
        { pid: 520, name: "zsh", cpuPercent: 0, memoryBytes: 6 * MB, depth: 0 },
        { pid: 521, name: "node", cpuPercent: 0.6, memoryBytes: 182 * MB, depth: 1 },
      ],
    },
    { id: "engine", kind: "engine", title: "cs-engine", processes: [{ pid: 300, name: "cs-engine", cpuPercent: 0.4, memoryBytes: 48 * MB, depth: 0 }] },
    { id: "helper:git", kind: "helper", title: "git", processes: [{ pid: 610, name: "git", cpuPercent: 0.05, memoryBytes: 9 * MB, depth: 0 }] },
  ],
};

const ESC = "\x1b[";
const PROMPT = `${ESC}1;36macme-api${ESC}0m ${ESC}35m(cs/rate-limiting)${ESC}0m $ `;

/** What each sample terminal has printed, in ANSI as a PTY sends it. */
const TERMINAL_OUTPUT: Record<string, string> = {
  "s-zsh": [
    `${PROMPT}git status --short`,
    ` ${ESC}31mM${ESC}0m src/routes/mod.rs`,
    `${ESC}32m??${ESC}0m src/middleware/rate_limit.rs`,
    `${PROMPT}ls`,
    `${ESC}1;34msrc${ESC}0m  ${ESC}1;34mtests${ESC}0m  Cargo.toml  README.md`,
    PROMPT,
  ].join("\r\n"),
  "s-dev": [
    `${ESC}2m> acme-web@0.1.0 dev${ESC}0m`,
    `${ESC}2m> vite${ESC}0m`,
    "",
    `  ${ESC}1;32mVITE${ESC}0m ${ESC}32mv8.3.8${ESC}0m  ready in ${ESC}1m312${ESC}0m ms`,
    "",
    `  ${ESC}32m➜${ESC}0m  ${ESC}1mLocal${ESC}0m:   ${ESC}36mhttp://localhost:5173/${ESC}0m`,
    `  ${ESC}2m➜  Network: use --host to expose${ESC}0m`,
    "",
  ].join("\r\n"),
  "s-test": [
    `${PROMPT}cargo test`,
    `${ESC}1;32m   Compiling${ESC}0m acme-api v0.4.0`,
    `${ESC}1;32m    Finished${ESC}0m test profile in 6.21s`,
    "running 3 tests",
    `test rate_limit::allows_under_limit ... ${ESC}32mok${ESC}0m`,
    `test rate_limit::sets_retry_after ... ${ESC}32mok${ESC}0m`,
    `test rate_limit::resets_each_minute ... ${ESC}31mFAILED${ESC}0m`,
    "",
    `test result: ${ESC}31mFAILED${ESC}0m. 2 passed; 1 failed`,
    `${ESC}1;31merror${ESC}0m: test failed, to rerun pass \`--test rate_limit\``,
    "",
  ].join("\r\n"),
};

/** Prints a sample terminal's output into its view, as the engine's output events would. */
export function feedTerminals(ids: string[] = Object.keys(TERMINAL_OUTPUT)): void {
  const encoder = new TextEncoder();
  for (const sessionId of ids) {
    const text = TERMINAL_OUTPUT[sessionId];
    if (text) emitBridgeEvent({ type: "output", sessionId, bytes: encoder.encode(text) });
  }
}

/** A bridge `input` that echoes keys back, so a sample terminal answers typing as a shell would. */
export function echoInput(sessionId: string, data: string): void {
  const echoed = data.replace(/\r/g, `\r\n${PROMPT}`).replace(/\x7f/g, "\b \b");
  emitBridgeEvent({ type: "output", sessionId, bytes: new TextEncoder().encode(echoed) });
}

/** What the sample repos hold, by repo and folder. */
const TREE: Record<string, Record<string, { name: string; dir: boolean; size?: number }[]>> = {
  "acme-api": {
    "": [
      { name: "src", dir: true },
      { name: "tests", dir: true },
      { name: "Cargo.toml", dir: false, size: 812 },
      { name: "README.md", dir: false, size: 2410 },
    ],
    src: [
      { name: "middleware", dir: true },
      { name: "routes", dir: true },
      { name: "main.rs", dir: false, size: 1630 },
    ],
  },
};

const PATHS: Record<string, string[]> = {
  "acme-api": ["src/main.rs", "src/middleware/rate_limit.rs", "src/routes/mod.rs", "src/routes/keys.rs", "tests/rate_limit.rs", "Cargo.toml", "README.md"],
  "acme-web": ["src/pages/settings.tsx", "src/pages/limits.tsx", "src/lib/api.ts", "package.json"],
  "acme-docs": ["guides/rate-limits.md", "guides/onboarding.md"],
};

const LINES: Record<string, { path: string; line: number; text: string }[]> = {
  "acme-api": [
    { path: "src/middleware/rate_limit.rs", line: 12, text: "pub struct RateLimit { per_minute: u32, buckets: DashMap<ApiKey, Bucket> }" },
    { path: "src/middleware/rate_limit.rs", line: 48, text: "    let limit = env::var(\"RATE_LIMIT_PER_MINUTE\").unwrap_or(\"100\".into());" },
    { path: "src/routes/mod.rs", line: 31, text: "        .layer(RateLimit::from_env())" },
  ],
  "acme-web": [{ path: "src/pages/limits.tsx", line: 7, text: "export function RateLimitBanner(props: { retryAfter: number }) {" }],
  "acme-docs": [{ path: "guides/rate-limits.md", line: 1, text: "# Rate limits" }],
};

/**
 * `threadWork` over the sample repos: folders, file names and lines, matched
 * case-blind on what was typed. Turns and file bodies stay unanswered.
 */
export const sampleThreadWork: AskHandler<"threadWork"> = (body) => {
  const repo = body.repo ?? "";
  const query = (body.query ?? "").toLowerCase();
  const answer = (result: Record<string, unknown>) => ({ type: "threadWork" as const, read: body.read, result: { ok: true, ...result } });
  switch (body.read) {
    case "files":
      return answer({ entries: TREE[repo]?.[body.path ?? ""] ?? [], truncated: false });
    case "search":
      return answer({ paths: (PATHS[repo] ?? []).filter((p) => p.toLowerCase().includes(query)), truncated: false });
    case "grep":
      return answer({
        matches: (LINES[repo] ?? []).flatMap((hit) => {
          const start = hit.text.toLowerCase().indexOf(query);
          return start < 0 ? [] : [{ ...hit, start, end: start + query.length }];
        }),
        truncated: false,
      });
    default:
      return undefined;
  }
};
