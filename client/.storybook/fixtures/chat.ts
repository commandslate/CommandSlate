// Sample chat messages for the chat timeline's stories: neutral words and
// paths, in the shape the engine's projected chat sends them.
import type { ChatMessage, ChatTurnEnd } from "../../src/engine/wire.ts";
import type { AskHandler } from "../mocks/index.ts";

/** A fixed afternoon, so a message's clock time reads the same on every run. */
export const AT = new Date(2026, 10, 27, 14, 32).getTime();

let seq = 0;

/** A message of [kind] said at [at], with anything else it carries. */
export function message(kind: ChatMessage["kind"], text: string, more: Partial<ChatMessage> = {}): ChatMessage {
  seq++;
  return { id: `m-${seq}`, seq, kind, text, at: AT, ...more };
}

/** A tool step: the CLI's tool name, the engine's verb, and what it acted on; [took] is how long its result took, absent while it runs. */
export function step(tool: string, text: string, detail?: string, took?: number, more: Partial<ChatMessage> = {}): ChatMessage {
  return message("tool", text, { tool, detail, resolvedAt: took === undefined ? undefined : AT + took, ...more });
}

export const EDIT_DIFF = [
  "@@ -12,6 +12,7 @@",
  " export async function refresh(session: Session): Promise<Session> {",
  "-  const token = await readToken(session.id);",
  "+  const token = await readToken(session.id, { fresh: true });",
  "+  if (!token) throw new SessionExpired(session.id);",
  "   return { ...session, token, refreshedAt: Date.now() };",
  " }",
  "",
].join("\n");

export const STEPS = {
  read: step("Read", "Read a file", "src/session.ts", 120, { result: "export async function refresh(session: Session) {\n  ...\n}" }),
  readMore: step("Read", "Read a file", "src/token.ts", 95),
  grep: step("Grep", "Searched the code", "readToken", 340, { result: "src/session.ts:14\nsrc/token.ts:3\ntest/session.test.ts:22" }),
  glob: step("Glob", "Searched the code", "src/**/*.test.ts", 60),
  shell: step("Bash", "Ran a command", "npm test -- session", 8_400, { result: "PASS test/session.test.ts\n  refresh\n    ✓ reads a fresh token (12 ms)\n    ✓ throws once the token is gone (3 ms)\n\nTests: 2 passed, 2 total" }),
  shellFailed: step("Bash", "Ran a command", "npm run lint", 2_100, {
    result: "src/session.ts\n  14:9  error  'token' is possibly undefined  @typescript-eslint/no-unnecessary-condition\n\n✖ 1 problem (1 error, 0 warnings)",
    resultIsError: true,
  }),
  edit: step("Edit", "Edited a file", "src/session.ts", 210, { diff: EDIT_DIFF }),
  web: step("WebSearch", "Searched the web", "OAuth refresh token rotation", 2_600),
  fetch: step("WebFetch", "Fetched a web page", "https://example.com/docs/tokens", 1_300),
  plan: step("TodoWrite", "Updated the plan", "3 steps", 40),
  subAgent: step("Task", "Started a sub-agent", "Find every caller of readToken", 48_000),
  board: step("mcp__commandslate-mcp__set_thread_state", "Set the thread's state", "working", 80),
  running: step("Bash", "Ran a command", "npm run build"),
} satisfies Record<string, ChatMessage>;

/** The paths the sample thread's checkouts hold, as `threadWork` read=locate finds them; any other path is not there. */
const FOUND: Record<string, { repo: string; dir: boolean }> = {
  "src/session.ts": { repo: "acme-api", dir: false },
  "src/token.ts": { repo: "acme-api", dir: false },
  "app/login/page.tsx": { repo: "acme-web", dir: false },
  src: { repo: "acme-api", dir: true },
  "README.md": { repo: "acme-api", dir: false },
};

/** Answers `threadWork` read=locate from [FOUND]; other reads stay pending. */
export const locate: AskHandler<"threadWork"> = (body) => {
  if (body.read !== "locate") return undefined;
  const path = (body.path ?? "").replace(/^acme-(api|web)\//, "");
  const hit = FOUND[path];
  return { type: "threadWork", read: "locate", result: hit ? { ok: true, repo: hit.repo, path, dir: hit.dir } : { ok: false, code: "notFound" } };
};

/** A finished turn's usage as Claude Code reports it. */
export function turnEnd(usage: Record<string, unknown>): ChatTurnEnd {
  return { endedAt: AT, usage };
}
