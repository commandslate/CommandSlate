// The deck's Workflows tab: every Claude Code `Workflow` run of the open
// thread's chat, or the open teammate's, as stacked cards, the working ones
// first. An agent
// opens in place with a way back. A run starting opens the tab, as does a
// click on its chat card.
//
// `_lib/` reads the runs; `_components/` draws them, each part with its
// stylesheet beside it.
import { useLayoutEffect, useRef } from "react";

import type { WorkflowRun } from "../../engine/wire.ts";
import { l10n } from "../l10n.ts";
import {
  openWorkflowAgent,
  stopWorkflow,
  toggleWorkflowPhase,
  useStore,
  workflowAgent,
  workflowsBack,
  workflowsFocusOf,
  type WorkflowsFocus,
} from "../store.ts";
import { AgentDetail, type ReadAgent } from "./_components/AgentDetail.tsx";
import { RunCard } from "./_components/RunCard.tsx";
import { splitRuns } from "./_lib/runs.ts";
import styles from "./Workflows.module.scss";

type WorkflowsActions = {
  onToggle: (runId: string, phase: string) => void;
  onOpenAgent: (runId: string, agentId: string) => void;
  onBack: () => void;
  onStop?: (runId: string) => void;
  read: ReadAgent;
};

/** The tab's body, for whichever runs and focus it is given. */
export function WorkflowsPanel(props: { runs: WorkflowRun[]; focus: WorkflowsFocus; actions: WorkflowsActions }) {
  const { runs, focus, actions } = props;
  const cards = useRef(new Map<string, HTMLDivElement>());
  const revealed = useRef(-1);
  const focused = focus.runId === undefined ? undefined : runs.find((r) => r.id === focus.runId);
  const agent = focus.agentId === undefined ? undefined : focused?.agents.find((a) => a.agentId === focus.agentId);

  // Each ask for a run scrolls to it, once.
  useLayoutEffect(() => {
    if (agent || revealed.current === focus.reveal) return;
    revealed.current = focus.reveal;
    if (focus.runId) cards.current.get(focus.runId)?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  });

  if (runs.length === 0) return <div className={styles.empty}>{l10n.workflowsEmpty}</div>;
  if (focused && agent) return <AgentDetail key={agent.agentId} run={focused} agent={agent} read={actions.read} onBack={actions.onBack} />;

  const { running, settled } = splitRuns(runs);
  const card = (run: WorkflowRun) => (
    <RunCard
      key={run.id}
      ref={(el) => {
        if (el) cards.current.set(run.id, el);
        else cards.current.delete(run.id);
      }}
      run={run}
      focused={run.id === focus.runId}
      isOpen={(phase) => focus.open.includes(`${run.id}\n${phase}`)}
      onToggle={(phase) => actions.onToggle(run.id, phase)}
      onOpenAgent={(agentId) => actions.onOpenAgent(run.id, agentId)}
      onStop={actions.onStop && (() => actions.onStop!(run.id))}
    />
  );
  return (
    <div className={styles.list} data-part="workflows">
      {running.length > 0 && (
        <>
          <span className={styles.heading}>{l10n.workflowsRunning(running.length)}</span>
          {running.map(card)}
        </>
      )}
      {settled.length > 0 && (
        <>
          <span className={styles.heading}>{l10n.workflowsFinished(settled.length)}</span>
          {settled.map(card)}
        </>
      )}
    </div>
  );
}

const ACTIONS: WorkflowsActions = {
  onToggle: (runId, phase) => toggleWorkflowPhase(runId, phase, "thread"),
  onOpenAgent: (runId, agentId) => openWorkflowAgent(runId, agentId, "thread"),
  onBack: () => workflowsBack("thread"),
  onStop: (runId) => void stopWorkflow(runId, "thread"),
  read: (runId, agentId) => workflowAgent(runId, agentId, "thread"),
};

/** The open thread's Workflows tab. */
export function Workflows() {
  const runs = useStore((s) => (s.chat && s.chat.threadId === s.threadId ? s.chat.workflowRuns : undefined));
  const focus = useStore(workflowsFocusOf);
  return <WorkflowsPanel runs={runs ?? []} focus={focus} actions={ACTIONS} />;
}

const TEAMMATE_ACTIONS: WorkflowsActions = {
  onToggle: (runId, phase) => toggleWorkflowPhase(runId, phase, "teammate"),
  onOpenAgent: (runId, agentId) => openWorkflowAgent(runId, agentId, "teammate"),
  onBack: () => workflowsBack("teammate"),
  onStop: (runId) => void stopWorkflow(runId, "teammate"),
  read: (runId, agentId) => workflowAgent(runId, agentId, "teammate"),
};

/** The open teammate's Workflows tab. */
function TeammateWorkflows() {
  const runs = useStore((s) => (s.teammateChat && s.teammateChat.teammateId === s.teammateId ? s.teammateChat.workflowRuns : undefined));
  const focus = useStore((s) => workflowsFocusOf(s, "teammate"));
  return <WorkflowsPanel runs={runs ?? []} focus={focus} actions={TEAMMATE_ACTIONS} />;
}

/** The deck's Workflows tab: the open teammate's on the Team page, else the open thread's. */
export function DeckWorkflows() {
  const team = useStore((s) => s.view === "team");
  return team ? <TeammateWorkflows /> : <Workflows />;
}
