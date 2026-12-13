// The chat's workflow runs, for each run's card to find its own where its
// `Workflow` call was, and what a click on a card does.
import { createContext, useContext } from "react";

import type { WorkflowRun } from "../../../engine/wire.ts";

type WorkflowRunsInChat = {
  /** Runs by the step message their call crossed as, else by the call's id. */
  byMessage: Map<string, WorkflowRun>;
  /** Shows a run in the deck's Workflows tab; absent where a chat has no deck. */
  open?: (runId: string) => void;
};

export function runsByMessage(runs: WorkflowRun[] | undefined): Map<string, WorkflowRun> {
  const map = new Map<string, WorkflowRun>();
  for (const run of runs ?? []) {
    map.set(run.id, run);
    if (run.messageId) map.set(run.messageId, run);
  }
  return map;
}

/**
 * [messages] with each run's step named as a `Workflow` call, so it draws as
 * the run's card. A teammate's chat is the phone's projection, which carries
 * no step's tool.
 */
export function withWorkflowSteps<M extends { id: string; kind: string; tool?: string }>(messages: M[], runs: WorkflowRun[] | undefined): M[] {
  const steps = new Set((runs ?? []).flatMap((r) => (r.messageId ? [r.messageId] : [])));
  if (steps.size === 0) return messages;
  return messages.map((m) => (m.kind === "tool" && m.tool === undefined && steps.has(m.id) ? { ...m, tool: "Workflow" } : m));
}

export const WorkflowRunsContext =createContext<WorkflowRunsInChat>({ byMessage: new Map() });

export const useWorkflowRuns = (): WorkflowRunsInChat => useContext(WorkflowRunsContext);
