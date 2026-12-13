// Neutral sample data for Claude Code workflow runs as the engine projects
// them (`workflowRuns` on threadChat, `workflowAgent`): a run in each state
// one can be in, agents in each of theirs, results of every shape the
// result view tells apart, and the `Workflow` call a chat card sits on.
// Times are relative to the moment the story loads.
import type { ChatMessage, WorkflowAgent, WorkflowAgentReply, WorkflowRun } from "../../src/engine/wire.ts";
import { ago, message, toolCall } from "./subAgents.tsx";

export function agent(fields: Partial<WorkflowAgent> & Pick<WorkflowAgent, "label" | "state">): WorkflowAgent {
  return { tokens: 0, ...fields };
}

export function run(fields: Partial<WorkflowRun> & Pick<WorkflowRun, "id">): WorkflowRun {
  return { status: "running", startedAt: ago(95), phases: [], logs: [], totalTokens: 0, canStop: true, hasFiles: true, agents: [], ...fields };
}

const FINDINGS = {
  findings: [
    { title: "Token bucket refills before the window ends", severity: "high", file: "src/limiter/bucket.ts", line: 42, summary: "The refill uses the request's own clock, so a burst at the edge of a window gets a second allowance.", isReal: true },
    { title: "Retry header is seconds, read as milliseconds", severity: "medium", file: "src/client/retry.ts", line: 17, summary: "Clients back off a thousandth as long as asked.", isReal: true },
    { title: "Unused import in the gateway", severity: "low", file: "src/gateway/index.ts", isReal: false },
  ],
};

/** Reviewing, two phases in: the first done, the second partly. */
export const REVIEW_RUN: WorkflowRun = run({
  id: "wf-review",
  messageId: "m-wf-review",
  taskId: "task-1",
  name: "Review the rate limiter",
  summary: "Checking each finding against the code",
  phases: ["Find", "Verify", "Report"],
  logs: ["Read 14 files", "3 findings to verify", "Verifying the bucket refill"],
  totalTokens: 184_200,
  agents: [
    agent({ label: "find:limiter", index: 0, agentId: "a1", phase: "Find", state: "done", result: "3 findings", resultValue: FINDINGS, tokens: 61_400, model: "claude-sonnet-5-5", firstAt: ago(92), lastAt: ago(51), toolsUsed: ["Read", "Grep"] }),
    agent({ label: "verify:bucket", index: 1, agentId: "a2", phase: "Verify", state: "running", activity: "Read src/limiter/bucket.ts", tokens: 40_100, firstAt: ago(50), lastAt: ago(3) }),
    agent({ label: "verify:retry", index: 2, agentId: "a3", phase: "Verify", state: "done", result: "Real: the header is in seconds", resultValue: { isReal: true, reason: "RFC 9110 says Retry-After is in seconds." }, tokens: 22_700, firstAt: ago(50), lastAt: ago(20) }),
    agent({ label: "verify:import", index: 3, phase: "Verify", state: "queued" }),
  ],
});

/** Every agent of a wide phase: enough for the status filter. */
export const WIDE_RUN: WorkflowRun = run({
  id: "wf-wide",
  messageId: "m-wf-wide",
  name: "Audit every package",
  phases: ["Audit"],
  agents: Array.from({ length: 12 }, (_, i) =>
    agent({ label: `audit:pkg-${i + 1}`, agentId: `w${i}`, phase: "Audit", state: i < 6 ? "done" : i === 6 ? "failed" : i < 10 ? "running" : "queued", error: i === 6 ? "Timed out reading the lockfile" : undefined, tokens: i < 7 ? 8000 + i * 900 : 0 }),
  ),
});

/** Finished with a result of findings. */
export const FINISHED_RUN: WorkflowRun = run({
  id: "wf-finished",
  messageId: "m-wf-finished",
  name: "Review the rate limiter",
  status: "completed",
  phases: ["Find", "Verify"],
  endedAt: ago(10),
  durationMs: 85_000,
  totalTokens: 212_000,
  canStop: false,
  result: "2 real findings",
  resultValue: { summary: "Two of the three findings are real.", ...FINDINGS, scores: { correctness: 7, clarity: 9, safety: 5 }, stats: { files: 14, minutes: 1.4 } },
  agents: REVIEW_RUN.agents.map((a) => ({ ...a, state: a.state === "failed" ? "failed" : "done", activity: undefined })),
});

export const FAILED_RUN: WorkflowRun = run({
  id: "wf-failed",
  messageId: "m-wf-failed",
  name: "Migrate the schema",
  status: "failed",
  detail: "The migrate agent failed: the test database is not reachable.",
  endedAt: ago(30),
  canStop: false,
  agents: [agent({ label: "migrate", agentId: "f1", state: "failed", error: "connect ECONNREFUSED 127.0.0.1:5432", tokens: 4100 })],
});

export const STOPPED_RUN: WorkflowRun = run({
  id: "wf-stopped",
  messageId: "m-wf-stopped",
  name: "Summarise the changelog",
  status: "stopped",
  endedAt: ago(40),
  canStop: false,
  agents: [agent({ label: "summarise", agentId: "s1", state: "running", tokens: 3000 })],
});

/** Launched; nothing reported yet. */
export const STARTING_RUN: WorkflowRun = run({ id: "wf-starting", messageId: "m-wf-starting", startedAt: ago(2) });

export const RUNS = [FINISHED_RUN, FAILED_RUN, STOPPED_RUN, WIDE_RUN, REVIEW_RUN];

/** The `Workflow` call a run's chat card sits on. */
export function workflowStep(r: WorkflowRun, running = r.status === "running"): ChatMessage {
  return { ...toolCall(r.messageId ?? r.id, "Workflow", r.name ?? "", { at: r.startedAt, running, took: 1 }), id: r.messageId ?? r.id };
}

/** A call before the engine has the run: its card says it is starting. */
export const LAUNCHING_STEP: ChatMessage = toolCall("m-wf-launching", "Workflow", "", { at: ago(1), running: true });

/** What `workflowAgent` answers for the running verifier. */
export const AGENT_READ: WorkflowAgentReply = {
  type: "workflowAgent",
  runId: "wf-review",
  agentId: "a2",
  prompt: "Check whether the token bucket really refills before its window ends.\n\nRead src/limiter/bucket.ts and its tests, then answer with isReal and a reason.",
  size: 4096,
  feed: [
    toolCall("af1", "Read", "src/limiter/bucket.ts", { at: ago(48) }),
    toolCall("af2", "Grep", "refill", { at: ago(40) }),
    message({ id: "af3", kind: "assistant", text: "The refill reads `Date.now()` per request.", at: ago(30) }),
    toolCall("af4", "Read", "src/limiter/bucket.test.ts", { at: ago(4), running: true }),
  ],
};
