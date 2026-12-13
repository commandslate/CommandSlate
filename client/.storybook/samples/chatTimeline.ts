// Neutral sample data for a thread's chat: a finished turn that read,
// searched, ran the tests and edited a file, then a live turn that started
// two sub-agents, with the usage, the changes row and a command card around
// them. Times are relative to the moment the story loads.
import type { ChatMessage, ChatTurnEnd, Checkout } from "../../src/engine/wire.ts";
import type { CommandCard } from "../../src/renderer/chat/_lib/cards.ts";
import { l10n } from "../../src/renderer/l10n.ts";
import type { Turn } from "../../src/renderer/turn-diffs/_lib/turns.ts";
import { SAMPLE_FOLDERS } from "./hub.tsx";
import { ago, EXPLORER, message, QUIET, REVIEWER, spawnStep, toolCall } from "./subAgents.tsx";

const LIMITS_DIFF = [
  "@@ -5,3 +5,3 @@",
  " export function limitFor(request: Request) {",
  "-  return request.ip ? limits.anonymous : limits.signedIn;",
  "+  return request.account ? limits.signedIn : limits.anonymous;",
  " }",
].join("\n");

const ANSWER = [
  "The limiter picks the **anonymous** bucket whenever a request has an IP, and every request has one, so signed-in users never reach their own limit.",
  "",
  "I changed `limitFor` in `src/api/limits.ts` to key on the account:",
  "",
  "```ts",
  "return request.account ? limits.signedIn : limits.anonymous;",
  "```",
  "",
  "The limiter tests pass. Visitors still get 60 requests a minute; signed-in users now get 600.",
].join("\n");

/** One finished turn: the question, the work folded behind one row, and the answer. */
export const FINISHED_TURN: ChatMessage[] = [
  message({ id: "u-1", kind: "user", at: ago(900), text: "Why does the API return 429 for signed-in users?" }),
  message({ id: "th-1", kind: "thinking", at: ago(895), text: "Start with where the limit is chosen, then check the middleware that applies it." }),
  toolCall("t-1", "Read", "src/api/limits.ts", { at: ago(890), took: 0.4, result: "export const limits = { ... }" }),
  toolCall("t-2", "Grep", "limitFor", { at: ago(885), took: 0.3, result: "src/api/middleware.ts:12\nsrc/api/limits.ts:6" }),
  toolCall("t-3", "Read", "src/api/middleware.ts", { at: ago(880), took: 0.5, result: "..." }),
  message({ id: "a-1", kind: "assistant", at: ago(870), text: "The limiter keys on the IP. I'll switch it to the account for signed-in requests." }),
  toolCall("t-4", "Edit", "src/api/limits.ts", { at: ago(860), took: 0.2, diff: LIMITS_DIFF, result: "The file was updated." }),
  toolCall("t-5", "Bash", "npm test -- limits", { at: ago(850), took: 14.2, result: "PASS test/limits.test.ts (6 tests)" }),
  message({ id: "a-2", kind: "assistant", at: ago(830), text: ANSWER }),
];

/** A finished turn whose first test run failed: commentary on the way, a failed step among the ones that worked. */
export const FAILED_STEP_TURN: ChatMessage[] = [
  message({ id: "u-6", kind: "user", at: ago(700), text: "Make the limiter tests cover signed-in requests." }),
  toolCall("t-7", "Read", "test/limits.test.ts", { at: ago(695), took: 0.3, result: "..." }),
  toolCall("t-8", "Grep", "signedIn", { at: ago(690), took: 0.2, result: "src/api/limits.ts:3" }),
  message({ id: "a-6", kind: "assistant", at: ago(685), text: "There is no signed-in case yet. I'll add one and run the suite." }),
  toolCall("t-9", "Edit", "test/limits.test.ts", { at: ago(680), took: 0.2, diff: LIMITS_DIFF, result: "The file was updated." }),
  toolCall("t-10", "Bash", "npm test -- limits", { at: ago(675), took: 9.1, failed: true, result: "FAIL test/limits.test.ts\n  expected 600, received 60" }),
  toolCall("t-11", "Read", "src/api/limits.ts", { at: ago(660), took: 0.3, result: "..." }),
  toolCall("t-12", "Bash", "npm test -- limits", { at: ago(655), took: 8.7, result: "PASS test/limits.test.ts (7 tests)" }),
  message({ id: "a-7", kind: "assistant", at: ago(640), text: "The signed-in case is covered now. The first run failed because the test built its request without an account; with one, all 7 tests pass." }),
];

/** A live turn with a step still running after two that finished. */
export const RUNNING_STEP_TURN: ChatMessage[] = [
  message({ id: "u-7", kind: "user", at: ago(60), text: "Run the whole suite before we ship." }),
  toolCall("t-13", "Read", "package.json", { at: ago(55), took: 0.2, result: "..." }),
  toolCall("t-14", "Bash", "npm run lint", { at: ago(50), took: 6.4, result: "No problems found." }),
  toolCall("t-15", "Bash", "npm test", { at: ago(40), running: true }),
];

/** A live turn: the operator's next ask, and two sub-agents at work on it. */
export const LIVE_TURN: ChatMessage[] = [
  message({ id: "u-2", kind: "user", at: ago(120), text: "Check whether acme-web and acme-mobile pick their limits the same way." }),
  message({ id: "a-3", kind: "assistant", at: ago(115), text: "I'll look at both at once." }),
  spawnStep(EXPLORER),
  spawnStep(QUIET),
];

/** A turn that went wrong: the error that ended it, then one the operator stopped. */
export const ERROR_TURNS: ChatMessage[] = [
  message({ id: "u-3", kind: "user", at: ago(600), text: "Deploy the preview." }),
  message({ id: "e-1", kind: "error", at: ago(590), fatal: true, text: "Claude Code exited: the preview token has expired. Sign in again and retry." }),
  message({ id: "u-4", kind: "user", at: ago(500), text: "Run the whole test suite." }),
  toolCall("t-6", "Bash", "npm test", { at: ago(495), running: true }),
  message({ id: "e-2", kind: "error", at: ago(480), cancelled: true, text: "Stopped" }),
];

/** The CLI compacted the conversation between the turns. */
export const COMPACTION: ChatMessage = message({ id: "c-1:compact", kind: "compaction", at: ago(300), text: l10n.compacted });

/** The single finished agent's turn, for a chat whose card has settled. */
export const REVIEW_TURN: ChatMessage[] = [
  message({ id: "u-5", kind: "user", at: ago(410), text: "Have someone review the retry change." }),
  spawnStep(REVIEWER),
  message({ id: "a-5", kind: "assistant", at: ago(215), text: "The reviewer found two small issues in `nextDelay`; both are one-line fixes." }),
];

/** That turn as the first after a pick in the model menu: it went to Claude Code on Sonnet at high. */
export const SWITCHED_TURN: ChatMessage[] = [{ ...REVIEW_TURN[0]!, switched: { provider: "claude", model: "sonnet", effort: "high" } }, ...REVIEW_TURN.slice(1)];

/** What the finished turn used, as Claude Code reported it. */
export const TURNS: ChatTurnEnd[] = [
  {
    endedAt: ago(829),
    outputTokens: 812,
    usage: { input_tokens: 1840, cache_read_input_tokens: 38_200, cache_creation_input_tokens: 2100, output_tokens: 812, total_cost_usd: 0.1234, context_tokens: 42_152, context_window: 200_000 },
  },
];

/** The finished turn changed one file in acme-api. */
export const CHANGES: Turn[] = [{ id: "turn-1", number: 1, prompt: "Why does the API return 429 for signed-in users?", endedAt: ago(829), repos: [{ name: "acme-api", files: 1, added: 1, removed: 1 }] }];

/** The changes with the running turn's listed after them; it leaves no row until it ends. */
export const CHANGES_LIVE: Turn[] = [...CHANGES, { id: "turn-live", number: 2, endedAt: 0, live: true, repos: [{ name: "acme-api", files: 2, added: 14, removed: 3 }] }];

/** A turn git could not read: its row says so rather than leaving it out. */
export const CHANGES_FAILED: Turn[] = [{ ...CHANGES[0]!, repos: [{ name: "acme-api", files: 0, added: 0, removed: 0, failed: true }] }];

/** The thread's checkout of acme-api, which the changes row opens the diff of. */
export const CHECKOUTS: Checkout[] = [{ folder: SAMPLE_FOLDERS[0]!, path: SAMPLE_FOLDERS[0]!, worktree: false, branch: "fix/limits", changed: 1 }];

/** A card a command this window carried out left between the turns. */
export const CARDS: CommandCard[] = [
  {
    id: 1,
    at: ago(700),
    command: "/btw does the mobile app read the limit headers?",
    title: l10n.slashBtwAnswered,
    tone: "info",
    body: "Yes: `SyncClient` reads `X-RateLimit-Remaining` and backs off when it reaches zero.",
  },
];
