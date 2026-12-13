// Sample side chats and forks for their stories: a Claude thread on an
// engine that keeps them, with neutral questions about a session cache.
import type { SideChat, ThreadRecord } from "../../src/engine/wire.ts";
import type { State } from "../../src/renderer/store.ts";
import { SAMPLE_MACHINE, SAMPLE_STATUS } from "../mocks/index.ts";

export const WORKSPACE = "/Users/sample/Workspaces/acme";

export const PARENT: ThreadRecord = {
  id: "t-cache",
  title: "Fix the session cache",
  dir: "t-cache",
  provider: "claude",
  folders: ["/users/sample/code/acme-api"],
  worktrees: [{ folder: "/users/sample/code/acme-api", path: "/Users/sample/.cs/wt/acme-api-3f2a", branch: "feature/session-cache", provenance: "created", baseBranch: "main" }],
};

export const FORK: ThreadRecord = {
  id: "t-cache-sqlite",
  title: "Fix the session cache (fork)",
  dir: "t-cache-sqlite",
  provider: "claude",
  folders: ["/users/sample/code/acme-api"],
  worktrees: [{ folder: "/users/sample/code/acme-api", path: "/Users/sample/.cs/wt/acme-api-9c1d", branch: "thread/t-cache-sqlite", provenance: "created", baseBranch: "feature/session-cache" }],
  forkedFrom: { threadId: PARENT.id, title: "Fix the session cache", turnId: "u-3", at: "2026-11-27T14:32:00.000Z" },
};

type Exchange = SideChat["exchanges"][number];
const exchange = (id: string, question: string, answer: string, more: Partial<Exchange> = {}): Exchange => ({ id, question, answer, state: "answered", ...more });

const TTL_ANSWER = [
  "The cache keeps a session for **15 minutes** (`SESSION_TTL_MS` in `src/session.ts`).",
  "",
  "A refresh resets the clock, so an active session never expires from the cache; only an idle one does.",
].join("\n");

const SQLITE_ANSWER = [
  "It would work, with two costs:",
  "",
  "1. Every read becomes a disk read, where the map is a memory lookup.",
  "2. The tests that build a cache per case would need a file each, or `:memory:`.",
  "",
  "Nothing in the conversation so far depends on the cache surviving a restart, so the map is enough unless that changes.",
].join("\n");

export const CHAT_TTL: SideChat = {
  id: "sc-1",
  title: "How long does the cache keep a session?",
  exchanges: [
    exchange("x-1", "How long does the cache keep a session?", TTL_ANSWER),
    exchange("x-2", "Would sqlite work instead of the in-memory map?", SQLITE_ANSWER),
  ],
};

export const CHAT_BROUGHT: SideChat = { ...CHAT_TTL, id: "sc-2", title: "Which tests cover token refresh?", broughtAt: "2026-11-27T14:40:00.000Z", exchanges: [exchange("x-1", "Which tests cover token refresh?", "`test/session.test.ts`, the two cases under `refresh`.")] };

/** Its last question is still being answered; the words so far come by notice. */
export const CHAT_ANSWERING: SideChat = {
  id: "sc-3",
  title: "What calls readToken?",
  exchanges: [exchange("x-1", "What calls readToken?", "", { state: "running", sideId: "side-a-1" })],
};

export const CHAT_STOPPED: SideChat = {
  id: "sc-4",
  title: "List every place the TTL is read",
  exchanges: [
    exchange("x-1", "List every place the TTL is read", "So far: `src/session.ts` and `src/token.ts`.", { state: "stopped" }),
    exchange("x-2", "And in the tests?", "", { state: "failed", error: "The session ended before it answered." }),
  ],
};

/** Asked with files: they are written on the question as a turn's are. */
export const CHAT_FILES: SideChat = {
  id: "sc-5",
  title: "Does this trace match the expiry path?",
  exchanges: [
    exchange(
      "x-1",
      "Does this trace match the expiry path? — Attached file(s): /Users/sample/Workspaces/acme/dropped/expiry-trace.log, /Users/sample/Workspaces/acme/dropped/cache-hits.png",
      "Yes. The trace ends in `evict`, which only the expiry path calls.",
    ),
    exchange("x-2", "Attached file(s): /Users/sample/Workspaces/acme/dropped/second-trace.log", "The same path, reached from `refresh` this time."),
  ],
};

type Skill = NonNullable<State["threadSkills"]>[string][number];
const skill = (name: string, origin: string, description: string): Skill => ({
  name,
  skill: name,
  description,
  path: `/Users/sample/.claude/skills/${name}/SKILL.md`,
  origin,
  source: "claude",
  userInvocable: true,
  modelInvocable: true,
  native: true,
});

/**
 * What a side chat's box reads of its thread on an engine that takes a
 * composed question: the skills `$` lists and the commands the chat's CLI
 * said it takes.
 */
export const composedStore = (): Partial<State> => ({
  status: { ...SAMPLE_STATUS, capabilities: ["run1", "btw1", "side1", "side2", "skills1", "slash1", "tmrg2"] },
  threadSkills: {
    [PARENT.id]: [skill("grilling", "user", "Grill the user relentlessly about a plan, decision, or idea."), skill("release-notes", "acme-api", "Write the release notes for a tagged version.")],
  },
  chat: { threadId: PARENT.id, provider: "claude", live: true, working: false, more: false, messages: [], slashCommands: ["review", "security-review", "mcp__tickets__triage", "clear", "compact"] },
});

/** A Claude thread on screen, on an engine that keeps side chats and forks. */
export const sideStore = (more: Partial<State> = {}): Partial<State> => ({
  status: { ...SAMPLE_STATUS, capabilities: ["run1", "btw1", "side1", "tmrg2"] },
  machine: SAMPLE_MACHINE,
  workspaceDir: WORKSPACE,
  view: "thread",
  threads: [PARENT, FORK],
  threadId: PARENT.id,
  ...more,
});

/** [chats] as the panel holds them once read, the first on show unless [shown] names another. */
export const withSideChats = (chats: SideChat[], shown?: string, more: Partial<State> = {}): Partial<State> =>
  sideStore({ sideChats: { threadId: PARENT.id, chats }, sideShown: shown === undefined ? {} : { [PARENT.id]: shown }, ...more });
