// What the chat's run card and the Workflows tab say about a Claude Code
// `Workflow` run, read off the engine's `workflowRuns`.
import type { ChatMessage, WorkflowAgent, WorkflowRun } from "../../../engine/wire.ts";
import { l10n } from "../../l10n.ts";
import { duration } from "../../lib/time.ts";

type RunStatus = WorkflowRun["status"];

/** Whether [tool] is Claude Code's `Workflow` tool, with or without an MCP prefix. */
export function isWorkflowTool(tool: string | undefined): boolean {
  if (!tool) return false;
  const cut = tool.lastIndexOf("__");
  return (cut >= 0 ? tool.slice(cut + 2) : tool).toLowerCase() === "workflow";
}

/** A run's status, or, before the engine knows the run, the call's: launching until its result, a refused call never ran. */
export function statusOf(run: WorkflowRun | undefined, step?: ChatMessage): RunStatus {
  if (run) return run.status;
  if (!step || (step.resolvedAt === undefined && step.result === undefined)) return "running";
  return step.resultIsError ? "failed" : "stopped";
}

/** How long a run has taken: live while it works, else its reported duration or its own start to end. */
export function runElapsed(run: WorkflowRun | undefined, now: number, started?: number): string | undefined {
  const from = run?.startedAt ?? started;
  if (!run || run.status === "running") return from === undefined ? undefined : duration(now - from);
  if (run.durationMs !== undefined) return duration(run.durationMs);
  return from === undefined || run.endedAt === undefined ? undefined : duration(run.endedAt - from);
}

/** The phase the run is on: the last one any agent has reached. */
function currentPhase(run: WorkflowRun): number | undefined {
  for (let i = run.phases.length - 1; i >= 0; i--) {
    if (run.agents.some((a) => a.phase === run.phases[i])) return i;
  }
  return undefined;
}

export const agentsIn = (run: WorkflowRun, phase: string): WorkflowAgent[] => run.agents.filter((a) => a.phase === phase);

/** The agents under no phase the run named. */
export const unphased = (run: WorkflowRun): WorkflowAgent[] => run.agents.filter((a) => a.phase === undefined || !run.phases.includes(a.phase));

export const settled = (agent: WorkflowAgent): boolean => agent.state === "done" || agent.state === "failed";

/** Where a run is in a word or two: starting, its phase, or how it ended. */
export function stateLabel(run: WorkflowRun): string {
  switch (run.status) {
    case "running": {
      if (run.agents.length === 0) return l10n.workflowRunStarting;
      const at = currentPhase(run);
      return at === undefined ? l10n.workflowRunKind : l10n.workflowRunPhase(run.phases[at]!, at + 1, run.phases.length);
    }
    case "completed":
      return l10n.workflowRunFinished;
    case "failed":
      return l10n.workflowRunFailed;
    default:
      return l10n.workflowRunStopped;
  }
}

/** An agent as a status: one that never settled before its run ended reads as stopped; a queued one has none yet. */
type AgentTone = "finished" | "failed" | "stopped" | "running" | null;

export function agentTone(run: WorkflowRun, agent: WorkflowAgent): AgentTone {
  if (agent.state === "done") return "finished";
  if (agent.state === "failed") return "failed";
  if (run.status !== "running") return "stopped";
  return agent.state === "running" ? "running" : null;
}

export function agentWord(tone: AgentTone): string {
  switch (tone) {
    case "finished":
      return l10n.subAgentFinished;
    case "failed":
      return l10n.subAgentFailed;
    case "stopped":
      return l10n.subAgentStopped;
    case "running":
      return l10n.subAgentWorking;
    default:
      return l10n.workflowAgentQueued;
  }
}

/** An agent's first model call to its last. */
export function agentDuration(agent: WorkflowAgent): string | undefined {
  return agent.firstAt === undefined || agent.lastAt === undefined ? undefined : duration(agent.lastAt - agent.firstAt);
}

const compact = new Intl.NumberFormat(undefined, { notation: "compact", maximumFractionDigits: 1 });
/** A token count, compact ("12K"). */
export const tokenCount = (n: number): string => compact.format(n);

/** Working runs first, each part newest first. */
export function splitRuns(runs: WorkflowRun[]): { running: WorkflowRun[]; settled: WorkflowRun[] } {
  const newest = [...runs].reverse();
  return { running: newest.filter((r) => r.status === "running"), settled: newest.filter((r) => r.status !== "running") };
}

/** The CLI's summary, unless it only names the run or its phase again. */
export function summaryOf(run: WorkflowRun): string | undefined {
  const s = run.summary?.trim();
  if (!s || s === run.name) return undefined;
  const at = currentPhase(run);
  return at !== undefined && s === run.phases[at] ? undefined : s;
}
