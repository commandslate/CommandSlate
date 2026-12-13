// Neutral sample data for the plan checklist and the live build card
// (plan1, build1).
import type { Decorator } from "@storybook/react-vite";

import type { ChatBuild, ChatMessage, ChatTodo } from "../../src/engine/wire.ts";
import type { Chat } from "../../src/renderer/store.ts";
import { ChatExtrasContext, NO_EXTRAS, buildsByStep } from "../../src/renderer/chat/_lib/chatExtras.ts";

export const THREAD = "t-sample";
export const WORKSPACE = "/Users/sample/acme";

const ago = (seconds: number) => Date.now() - seconds * 1000;

export const PLAN: ChatTodo[] = [
  { text: "Read the rate limiter", status: "completed" },
  { text: "Find where signed-in users hit the anonymous bucket", status: "completed" },
  { text: "Key the bucket by user id", status: "inProgress" },
  { text: "Add a regression test", status: "pending" },
  { text: "Run the API tests", status: "pending" },
];

export const PLAN_DONE: ChatTodo[] = PLAN.map((t) => ({ ...t, status: "completed" }));

export const planStep = (todos: ChatTodo[]): ChatMessage => ({ id: "m-plan", seq: 3, kind: "tool", text: "Planned", tool: "TodoWrite", at: ago(90), plan: todos });

/** A chat that is on a turn whose newest plan is [step]. */
export const workingOn = (step: ChatMessage, working = true): Partial<{ chat: Chat; threadId: string; workspaceDir: string }> => ({
  threadId: THREAD,
  workspaceDir: WORKSPACE,
  chat: { threadId: THREAD, provider: "claude", live: true, working, more: false, messages: [step] },
});

export const shellStep = (id: string, command: string): ChatMessage => ({ id, seq: 5, kind: "tool", text: "Ran", tool: "Bash", detail: command, at: ago(40) });

const TEST_LINES = [
  "   Compiling acme-api v0.4.1 (/Users/sample/acme/api)",
  "    Finished `test` profile [unoptimized + debuginfo] target(s) in 6.42s",
  "     Running unittests src/lib.rs (target/debug/deps/acme_api-3f1c)",
  "running 48 tests",
  "test limiter::tests::anonymous_bucket ... ok",
  "test limiter::tests::signed_in_bucket ... ok",
];

export const BUILD_RUNNING: ChatBuild = { messageId: "m-build", label: "cargo test", kind: "test", outcome: "running", phase: "Running unittests", startedAt: ago(37), lines: TEST_LINES };
export const BUILD_STARTING: ChatBuild = { messageId: "m-build", label: "cargo build", kind: "build", outcome: "running", startedAt: ago(2) };
export const BUILD_PASSED: ChatBuild = { ...BUILD_RUNNING, outcome: "succeeded", phase: undefined, exitCode: 0, endedAt: ago(-5), lines: [...TEST_LINES, "test result: ok. 48 passed; 0 failed; 0 ignored"] };
export const BUILD_FAILED: ChatBuild = {
  ...BUILD_RUNNING,
  outcome: "failed",
  phase: undefined,
  exitCode: 101,
  endedAt: ago(-12),
  lines: [
    ...TEST_LINES,
    "test limiter::tests::keyed_by_user ... FAILED",
    "error: test failed, to rerun pass `--lib`",
    "thread 'limiter::tests::keyed_by_user' panicked at src/limiter.rs:88:9:",
    "error[E0308]: mismatched types",
    "test result: FAILED. 47 passed; 1 failed; 0 ignored",
  ],
};
export const BUILD_STOPPED: ChatBuild = { ...BUILD_RUNNING, kind: "build", label: "npm run build", outcome: "stopped", phase: undefined, endedAt: ago(10) };
export const MONITOR: ChatBuild = { messageId: "m-build", label: "Watch the deploy log", kind: "monitor", background: true, outcome: "running", startedAt: ago(250), lines: ["deploy: pulling image", "deploy: 2/3 replicas ready"] };
export const BACKGROUND_BUILD: ChatBuild = { ...BUILD_RUNNING, kind: "build", label: "npm run build", background: true, phase: "Bundling", startedAt: ago(4 * 60 + 12) };

/** Puts [builds] where the cards find them, in thread [THREAD]. */
export const withWork =
  (builds: ChatBuild[] = []): Decorator =>
  (Story) => (
    <ChatExtrasContext.Provider value={{ ...NO_EXTRAS, threadId: THREAD, builds: buildsByStep(builds) }}>
      <Story />
    </ChatExtrasContext.Provider>
  );
