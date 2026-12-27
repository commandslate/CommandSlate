// Neutral sample data for the chat's sub-agents and the steps around them:
// tool calls as the engine projects them, the spawning step a timeline
// crosses, and the agents the engine keeps in each state one can be in.
// Times are relative to the moment the story loads, so "1m 35s" stays true.
import type { Decorator } from "@storybook/react-vite";
import { action } from "storybook/actions";

import type { ChatMessage, ChatSubAgent } from "../../src/engine/wire.ts";
import { SubAgentsContext } from "../../src/renderer/chat/_lib/subAgents.ts";

/** [seconds] before the story loaded, as epoch milliseconds. */
export const ago = (seconds: number): number => Date.now() - seconds * 1000;

let seq = 0;

/** One chat message; it was said a minute ago unless `at` says otherwise. */
export function message(fields: Partial<ChatMessage> & Pick<ChatMessage, "id" | "kind">): ChatMessage {
  return { seq: ++seq, text: "", at: ago(60), ...fields };
}

/** The engine's verb line for each tool the samples call. */
const VERBS: Record<string, string> = {
  Read: "Read a file",
  Grep: "Searched the code",
  Glob: "Searched the code",
  Bash: "Ran a command",
  Edit: "Edited a file",
  Task: "Started a sub-agent",
  WebFetch: "Fetched a web page",
};

/** A tool call that took [took] seconds, or still runs with `running`. */
export function toolCall(
  id: string,
  tool: string,
  detail: string,
  opts: { at?: number; took?: number; result?: string; failed?: boolean; running?: boolean; diff?: string } = {},
): ChatMessage {
  const at = opts.at ?? ago(90);
  const done = opts.running ? {} : { result: opts.result ?? "", resultIsError: opts.failed || undefined, resolvedAt: at + (opts.took ?? 1.2) * 1000 };
  return message({ id, kind: "tool", tool, text: VERBS[tool] ?? tool, detail, at, diff: opts.diff, ...done });
}

const READ_OUTPUT = [
  "export const limits = {",
  "  anonymous: { perMinute: 60 },",
  "  signedIn: { perMinute: 600 },",
  "};",
  "",
  "export function limitFor(request: Request) {",
  "  return request.ip ? limits.anonymous : limits.signedIn;",
  "}",
].join("\n");

const GREP_OUTPUT = ["src/api/middleware.ts:12:  const limit = limitFor(request);", "src/api/limits.ts:6:export function limitFor(request: Request) {", "test/limits.test.ts:3:import { limitFor } from \"../src/api/limits\";"].join("\n");

/** The explorer's log while it works: two reads, a search, a thought and a command still running. */
export const EXPLORER_FEED: ChatMessage[] = [
  toolCall("ex-1", "Read", "src/api/limits.ts", { at: ago(92), took: 0.4, result: READ_OUTPUT }),
  toolCall("ex-2", "Grep", "limitFor", { at: ago(80), took: 0.3, result: GREP_OUTPUT }),
  message({ id: "ex-3", kind: "thinking", at: ago(70), text: "The limiter picks the anonymous bucket whenever the request has an IP, which every request does, so signed-in users never reach their own limit." }),
  toolCall("ex-4", "Read", "src/api/middleware.ts", { at: ago(60), took: 0.5, result: "import { limitFor } from \"./limits\";\n..." }),
  toolCall("ex-5", "Bash", "npm test -- limits", { at: ago(8), running: true }),
];

const REVIEW_ANSWER = [
  "## Findings",
  "",
  "- `retry.ts` backs off exponentially but never caps the delay, so a long outage waits minutes between tries.",
  "- The jitter is applied before the cap would be, which keeps the retries from spreading out.",
  "",
  "Both are one-line fixes in `nextDelay`.",
].join("\n");

const REVIEW_FEED: ChatMessage[] = [
  toolCall("rv-1", "Read", "src/http/retry.ts", { at: ago(390), took: 0.3, result: "export function nextDelay(attempt: number) {\n  return 2 ** attempt * 100 + jitter();\n}" }),
  toolCall("rv-2", "Grep", "nextDelay", { at: ago(370), took: 0.2, result: "src/http/retry.ts:4\nsrc/http/client.ts:31" }),
  toolCall("rv-3", "Read", "src/http/client.ts", { at: ago(350), took: 0.4, result: "..." }),
  toolCall("rv-4", "Bash", "npm test -- retry", { at: ago(300), took: 18.4, result: "PASS test/retry.test.ts (4 tests)" }),
  message({ id: "rv-5", kind: "assistant", at: ago(225), text: REVIEW_ANSWER }),
];

const MIGRATION_FEED: ChatMessage[] = [
  toolCall("mg-1", "Read", "migrations/0042_add_limits.sql", { at: ago(250), took: 0.2, result: "ALTER TABLE accounts ADD COLUMN rate_limit integer NOT NULL;" }),
  toolCall("mg-2", "Bash", "npm run migrate -- --dry-run", {
    at: ago(240),
    took: 6.1,
    failed: true,
    result: "error: column \"rate_limit\" of relation \"accounts\" contains null values\n    at Migration.run (migrate.js:88:11)",
  }),
  message({ id: "mg-3", kind: "error", at: ago(232), text: "The dry-run failed: existing rows have no value for the new column." }),
];

/** A whole sub-agent; the fields a sample does not name are the engine's defaults. */
export function subAgent(fields: Partial<ChatSubAgent> & Pick<ChatSubAgent, "id" | "status">): ChatSubAgent {
  return { outputAvailable: true, toolCalls: 0, feed: [], ...fields };
}

/** At work on the second step of its plan, a command running. */
export const EXPLORER: ChatSubAgent = subAgent({
  id: "agent-explore",
  messageId: "m-task-explore",
  name: "Explore",
  description: "Find where rate limits are read",
  prompt:
    "Find every place the API decides which rate limit applies to a request. List the files and the functions, and say which bucket a signed-in user lands in and why. Do not change any code.",
  model: "haiku",
  status: "running",
  startedAt: ago(95),
  lastOutputAt: ago(2),
  lastActivity: "Bash npm test -- limits",
  toolCalls: 5,
  todos: [
    { text: "Find where limits are read", status: "completed" },
    { text: "Trace the middleware", status: "inProgress" },
    { text: "Write up what applies to whom", status: "pending" },
  ],
  feed: EXPLORER_FEED,
});

/** Done, with an answer its last words already said. */
export const REVIEWER: ChatSubAgent = subAgent({
  id: "agent-review",
  messageId: "m-task-review",
  name: "code-reviewer",
  description: "Review the retry change",
  prompt: "Review the change to src/http/retry.ts for correctness: the back-off, the jitter and the cap. Report anything that would retry too often or too rarely.",
  model: "sonnet",
  status: "finished",
  startedAt: ago(400),
  endedAt: ago(220),
  toolCalls: 4,
  answer: REVIEW_ANSWER,
  feed: REVIEW_FEED,
  editedFiles: [],
});

/** Stopped on a failed command. */
export const MIGRATOR: ChatSubAgent = subAgent({
  id: "agent-migrate",
  messageId: "m-task-migrate",
  name: "general-purpose",
  description: "Dry-run the limits migration",
  prompt: "Run the pending migration against the local database as a dry-run and report whether it applies cleanly.",
  status: "failed",
  startedAt: ago(255),
  endedAt: ago(230),
  toolCalls: 2,
  answer: "The dry-run stopped: `accounts.rate_limit` is NOT NULL and existing rows have no value. Give the column a default, or backfill it first.",
  feed: MIGRATION_FEED,
});

/** Working, but nothing has come from it for three minutes. */
export const QUIET: ChatSubAgent = subAgent({
  id: "agent-quiet",
  messageId: "m-task-quiet",
  name: "Explore",
  description: "Map the web client's API calls",
  status: "running",
  startedAt: ago(420),
  lastOutputAt: ago(200),
  lastActivity: "Glob src/**/*.ts",
  toolCalls: 12,
  feed: [toolCall("qt-1", "Glob", "src/**/*.ts", { at: ago(205), took: 0.6, result: "84 files" })],
});

/** Its harness does not stream what it does. */
export const UNSTREAMED: ChatSubAgent = subAgent({
  id: "agent-unstreamed",
  messageId: "m-task-unstreamed",
  name: "worker",
  description: "Update the API docs",
  status: "running",
  startedAt: ago(40),
  outputAvailable: false,
});

/** Stopped by the operator before it finished. */
export const ABORTED: ChatSubAgent = subAgent({
  id: "agent-aborted",
  messageId: "m-task-aborted",
  name: "Explore",
  description: "Benchmark the limiter",
  status: "aborted",
  startedAt: ago(600),
  endedAt: ago(560),
  toolCalls: 1,
  feed: [toolCall("ab-1", "Bash", "npm run bench", { at: ago(590), took: 30, result: "^C" })],
});

/** The step an agent's line sits at: its spawning call, finished once the agent is. */
export function spawnStep(agent: ChatSubAgent, at = agent.startedAt ?? ago(60)): ChatMessage {
  const settled = agent.status !== "running" && agent.status !== "paused";
  return toolCall(agent.messageId ?? `step-${agent.id}`, "Task", agent.description ?? "", {
    at,
    running: !settled,
    took: settled && agent.endedAt !== undefined ? (agent.endedAt - at) / 1000 : undefined,
    result: agent.answer,
    failed: agent.status === "failed",
  });
}

/** A log long enough that the panel offers the earlier steps. */
export const LONG_FEED: ChatMessage[] = Array.from({ length: 42 }, (_, i) =>
  toolCall(`long-${i}`, i % 3 === 0 ? "Grep" : "Read", i % 3 === 0 ? `handler${i}` : `src/routes/route${i}.ts`, { at: ago(600 - i * 12), took: 0.2 + (i % 5) / 10, result: `match ${i}` }),
);

/** The chat's agents, by the step each line sits at, as Chat provides them; opening one logs as `open`. */
export const withSubAgents =
  (agents: ChatSubAgent[]): Decorator =>
  (Story) => (
    <SubAgentsContext.Provider value={{ byMessage: new Map(agents.flatMap((a) => (a.messageId ? [[a.messageId, a] as const] : []))), provider: () => "claude", open: action("open") }}>
      <Story />
    </SubAgentsContext.Provider>
  );
