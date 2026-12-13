// Neutral sample data for the deck and the surfaces it holds: a thread on
// two repos, their trees and files as `threadWork` reads them, terminal
// sessions, and a frame the size of the deck beside the chat.
import type { Decorator } from "@storybook/react-vite";
import type { CSSProperties } from "react";

import type { SessionInfo } from "../../src/engine/wire.ts";
import type { Entry, FileBody } from "../../src/renderer/explorer/_lib/files.ts";
import type { ExplorerState, State } from "../../src/renderer/store.ts";
import { emitBridgeEvent, SAMPLE_MACHINE, SAMPLE_STATUS, type AskHandler } from "../mocks/index.ts";
import { API_CHECKOUT, WEB_CHECKOUT } from "./git.ts";

export const WORKSPACE_DIR = "/Users/sample/.commandslate/workspaces/acme";
export const THREAD_ID = "t-4f2a9";

/** A thread open on acme-api and acme-web, the way the deck finds the store. */
export const threadStore = (extra: Partial<State> = {}): Partial<State> => ({
  status: SAMPLE_STATUS,
  machine: SAMPLE_MACHINE,
  workspaceDir: WORKSPACE_DIR,
  threadId: THREAD_ID,
  view: "thread",
  checkouts: [API_CHECKOUT, WEB_CHECKOUT],
  ...extra,
});

/** An Explorer as the store keeps one, with anything a story changes. */
export const explorerOf = (extra: Partial<ExplorerState> = {}): ExplorerState => ({ open: [], active: null, tree: true, expanded: [], revealed: null, ...extra });

/** A box the size of the deck beside the chat, so a surface lays itself out as in the window. */
export const deckFrame =
  (width = 420, height = 620): Decorator =>
  (Story) => (
    <div style={{ width, height, display: "flex", flexDirection: "column", background: "var(--cs-bg)", overflow: "hidden" }}>
      <Story />
    </div>
  );

/** A narrower strip with the deck's fill, for a row or a bar on its own. */
export const deckStrip =
  (width: number | string = 420, style: CSSProperties = {}): Decorator =>
  (Story) => (
    <div style={{ width, background: "var(--cs-bg)", border: "1px solid var(--cs-border)", borderRadius: "var(--cs-radius-lg)", padding: "var(--cs-space-xs) 0", ...style }}>
      <Story />
    </div>
  );

// ------------------------------------------------------------ files

const dir = (name: string): Entry => ({ name, dir: true });
const file = (name: string, size = 1200): Entry => ({ name, dir: false, size });

/** Each folder's entries, by repo and path; a repo's top is its name alone. */
export const FOLDERS: Record<string, Entry[]> = {
  "acme-api": [dir(".git"), dir("docs"), dir("src"), dir("test"), file(".gitignore"), file("Dockerfile"), file("package.json"), file("README.md"), file("tsconfig.json")],
  "acme-api/src": [dir("legacy"), dir("limits"), file("app.ts"), file("logger.ts"), file("server.ts")],
  "acme-api/src/limits": [file("bucket.ts"), file("config.ts")],
  "acme-api/src/legacy": [file("throttle.ts")],
  "acme-api/docs": [file("rate-limits.md"), file("architecture.svg"), file("diagram.png")],
  "acme-api/test": [file("bucket.test.ts"), file("server.test.ts")],
  "acme-web": [dir(".git"), dir("public"), dir("src"), file("index.html"), file("package.json"), file("vite.config.ts")],
  "acme-web/src": [dir("components"), file("App.tsx"), file("main.tsx"), file("styles.scss")],
  "acme-web/src/components": [file("Header.tsx"), file("RateLimitBanner.tsx")],
  "acme-web/public": [file("favicon.svg"), file("robots.txt")],
};

const SERVER_TS = `import { createServer } from "node:http";

import { createApp } from "./app.ts";
import { rateLimit } from "./limits/bucket.ts";
import { logger } from "./logger.ts";

const app = createApp();
app.use(logger({ level: "info" }));
app.use(rateLimit({ perKey: 60, burst: 10 }));

app.get("/health", () => ({ ok: true }));

app.get("/v1/orders", async (req) => {
  const orders = await req.db.orders.list({ owner: req.key.owner, limit: 50 });
  return { orders };
});

const server = createServer(app.handle);
server.keepAliveTimeout = 30_000;
server.listen(Number(process.env.PORT ?? 8080));
`;

export const README_MD = `# acme-api

The public API behind acme-web and the mobile apps.

Requests are rate limited per API key: 60 a minute, with bursts of 10.
See [the rate limits](docs/rate-limits.md).

## Running it

\`\`\`sh
npm install
npm run dev
\`\`\`

| Variable | Default | What it sets |
| --- | --- | --- |
| \`PORT\` | 8080 | The port the server listens on |
| \`LOG_LEVEL\` | info | How much the logger says |
`;

export const ARCHITECTURE_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="140" viewBox="0 0 320 140">
  <rect x="10" y="40" width="90" height="60" rx="8" fill="#3b82f6"/>
  <rect x="220" y="40" width="90" height="60" rx="8" fill="#10b981"/>
  <path d="M100 70h120" stroke="#64748b" stroke-width="3" marker-end="url(#a)"/>
  <defs><marker id="a" markerWidth="8" markerHeight="8" refX="6" refY="4" orient="auto"><path d="M0 0l8 4-8 4z" fill="#64748b"/></marker></defs>
  <text x="55" y="75" font-family="sans-serif" font-size="14" fill="#fff" text-anchor="middle">client</text>
  <text x="265" y="75" font-family="sans-serif" font-size="14" fill="#fff" text-anchor="middle">acme-api</text>
</svg>
`;

/** A 16 by 16 PNG checkerboard, as the engine sends a picture: base64 with its mime. */
const PNG = "iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAIAAACQkWg2AAAAJUlEQVR4nGP4+PUnHFk3fYMjXOIMg1ADMYqQxQejhkEYrCMxHgCeAUkf7o1k1gAAAABJRU5ErkJggg==";

const text = (body: string): FileBody => ({ kind: "text", size: body.length, text: body });

/** Each file's body, by repo and path. A file not here reads as unreadable. */
export const FILES: Record<string, FileBody> = {
  "acme-api/src/server.ts": text(SERVER_TS),
  "acme-api/src/app.ts": text('export function createApp() {\n  return { use() {}, get() {}, handle() {} };\n}\n'),
  "acme-api/src/limits/bucket.ts": text("export type Bucket = { tokens: number; at: number };\n"),
  "acme-api/package.json": text('{\n  "name": "acme-api",\n  "version": "2.4.0",\n  "type": "module",\n  "scripts": { "dev": "node --watch src/server.ts", "test": "node --test" }\n}\n'),
  "acme-api/README.md": { kind: "markdown", size: README_MD.length, text: README_MD },
  "acme-api/docs/rate-limits.md": { kind: "markdown", size: 220, text: "# Rate limits\n\nEach API key has a bucket of 10 tokens that refills at one a second.\n" },
  "acme-api/docs/architecture.svg": text(ARCHITECTURE_SVG),
  "acme-api/docs/diagram.png": { kind: "image", size: 98, mime: "image/png", data: PNG },
  "acme-api/Dockerfile": { kind: "binary", size: 4096 },
  "acme-api/test/server.test.ts": { kind: "too_large", size: 12_000_000 },
  "acme-web/src/App.tsx": text('export function App() {\n  return <main className="app">Acme</main>;\n}\n'),
};

/** A long file the engine cut at its cap. */
export const CUT_FILE: FileBody = { kind: "text", size: 900_000, truncated: true, text: Array.from({ length: 400 }, (_, i) => `export const row${i} = ${i};`).join("\n") };

const everyFile = (repo: string): string[] => {
  const out: string[] = [];
  const walk = (path: string) => {
    for (const entry of FOLDERS[path ? `${repo}/${path}` : repo] ?? []) {
      const inside = path ? `${path}/${entry.name}` : entry.name;
      if (entry.dir) walk(inside);
      else out.push(inside);
    }
  };
  walk("");
  return out;
};

export type SampleFiles = {
  folders?: Record<string, Entry[]>;
  files?: Record<string, FileBody>;
  /** Folders whose listing the engine cut. */
  truncated?: string[];
  /** Reads that never answer, to show a surface waiting. */
  pending?: boolean;
};

/**
 * Answers `threadWork` as the engine reads the thread's checkouts: a
 * folder's entries, a file's body and a name search over every file.
 */
export function threadWork(sample: SampleFiles = {}): AskHandler<"threadWork"> {
  const folders = sample.folders ?? FOLDERS;
  const files = sample.files ?? FILES;
  return (body) => {
    if (sample.pending) return undefined;
    const repo = body.repo ?? "";
    const key = body.path ? `${repo}/${body.path}` : repo;
    const answer = (result: Record<string, unknown>) => ({ type: "threadWork" as const, read: body.read, result });
    switch (body.read) {
      case "files": {
        const entries = folders[key];
        return answer(entries ? { ok: true, entries, truncated: sample.truncated?.includes(key) ?? false } : { ok: false, code: "notFound" });
      }
      case "file": {
        const found = files[key];
        return answer(found ? { ok: true, ...found } : { ok: false, code: "notFound" });
      }
      case "search": {
        const query = (body.query ?? "").toLowerCase();
        const paths = everyFile(repo).filter((path) => path.toLowerCase().includes(query));
        return answer({ ok: true, paths, truncated: false });
      }
      default:
        return answer({ ok: false, code: "unsupported" });
    }
  };
}

// ------------------------------------------------------------ terminals

const session = (sessionId: string, paneId: string, label: string, running = true, kind: SessionInfo["kind"] = "pty"): SessionInfo => ({
  sessionId,
  key: { boardDir: WORKSPACE_DIR, paneId },
  pid: 4100,
  running,
  bufferedBytes: 0,
  startedAt: new Date(Date.now() - 20 * 60_000).toISOString(),
  label,
  exitCode: running ? undefined : 0,
  attached: false,
  kind,
  cwd: API_CHECKOUT.path,
});

/** Two shells the deck started, a dev server the agent runs, and a test run that has ended. */
export const SESSIONS: SessionInfo[] = [
  session("s-shell-1", `deck-term-${THREAD_ID}-1`, "Shell 1"),
  session("s-shell-2", `deck-term-${THREAD_ID}-2`, "Shell 2"),
  session("s-run-dev", `run-node-acme-api-dev`, "acme-api:dev"),
  session("s-run-test", `run-node-acme-api-test`, "acme-api:test", false),
];

/** What each sample terminal has on its screen, written once it attaches. */
const SCREENS: Record<string, string> = {
  "s-shell-1": "\x1b[32msample@mac\x1b[0m \x1b[34macme-api-t4f2a9\x1b[0m (feature/rate-limits) $ git status --short\r\nM  src/limits/bucket.ts\r\nA  src/limits/config.ts\r\n M src/server.ts\r\n?? docs/rate-limits.md\r\n\x1b[32msample@mac\x1b[0m \x1b[34macme-api-t4f2a9\x1b[0m (feature/rate-limits) $ ",
  "s-shell-2": "\x1b[32msample@mac\x1b[0m \x1b[34macme-api-t4f2a9\x1b[0m $ ",
  "s-run-dev": "> acme-api@2.4.0 dev\r\n> node --watch src/server.ts\r\n\r\n\x1b[2m14:32:07\x1b[0m listening on :8080\r\n\x1b[2m14:32:11\x1b[0m GET /v1/orders 200 12ms\r\n\x1b[2m14:32:12\x1b[0m GET /v1/orders \x1b[33m429\x1b[0m 1ms\r\n",
  "s-run-test": "> acme-api@2.4.0 test\r\n> node --test\r\n\r\n\x1b[32m✔\x1b[0m refills a bucket (1.2ms)\r\n\x1b[32m✔\x1b[0m answers 429 when empty (0.4ms)\r\n\x1b[2mℹ tests 2  pass 2  fail 0\x1b[0m\r\n",
};

/** Answers `attach` with the session, then writes its screen as the catch-up would. */
export const attachTerminal: AskHandler<"attach"> = ({ key }) => {
  const found = SESSIONS.find((s) => s.key.paneId === key.paneId);
  if (!found) return { ok: false, reason: "No such session" };
  setTimeout(() => emitBridgeEvent({ type: "output", sessionId: found.sessionId, bytes: new TextEncoder().encode(SCREENS[found.sessionId] ?? "") }), 50);
  return { type: "attached", sessionId: found.sessionId, session: found };
};
