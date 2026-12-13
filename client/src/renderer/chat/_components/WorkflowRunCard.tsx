import { ChevronRight } from "lucide-react";
import type { ReactNode } from "react";

import type { ChatMessage, WorkflowRun } from "../../../engine/wire.ts";
import { l10n } from "../../l10n.ts";
import { useNow } from "../../lib/time.ts";
import { DotStrip } from "../../workflows/_components/DotStrip.tsx";
import { resultLine } from "../../workflows/_lib/result.ts";
import { runElapsed, stateLabel, statusOf } from "../../workflows/_lib/runs.ts";
import { useWorkflowRuns } from "../_lib/workflowRuns.ts";
import styles from "./WorkflowRunCard.module.scss";

/**
 * A Claude Code `Workflow` run where it was launched: its name, where it
 * is, its agent count and time, and one square per agent. It never expands;
 * a click shows the run in the deck's Workflows tab, which holds the detail.
 */
export function WorkflowRunCard(props: { step: ChatMessage; run?: WorkflowRun; onOpen?: (runId: string) => void }) {
  const inChat = useWorkflowRuns();
  const { step } = props;
  const run = props.run ?? inChat.byMessage.get(step.id);
  const open = props.onOpen ?? inChat.open;
  const status = statusOf(run, step);
  const running = status === "running";
  const started = run?.startedAt ?? step.at;
  const now = useNow(running);
  const elapsed = runElapsed(run, now, started);
  const agents = run?.agents ?? [];
  const outcome = (status === "completed" ? resultLine(run?.resultValue ?? run?.result) : status === "failed" ? (run?.detail ?? step.result) : undefined)?.trim();

  const body: ReactNode = (
    <>
      <div className={styles.head}>
        <span className={styles.name}>{run?.name ?? l10n.workflowRunCardStarting}</span>
        {open && <ChevronRight size={16} className={styles.chevron} />}
      </div>
      {run && (
        <div className={styles.facts}>
          <span data-status={running ? undefined : status}>{stateLabel(run)}</span>
          {agents.length > 0 && <span>{l10n.workflowRunAgents(agents.length)}</span>}
          {elapsed && <span className={styles.figure}>{elapsed}</span>}
        </div>
      )}
      <DotStrip agents={agents} settled={!running} />
      {outcome && (
        <p className={styles.outcome} data-failed={status === "failed" || undefined}>
          {outcome}
        </p>
      )}
    </>
  );
  const runId = run?.id ?? step.id;
  return (
    <div className={styles.frame} data-item="workflow-run">
      {open ? (
        <button className={styles.card} title={l10n.workflowRunOpenHint} aria-label={l10n.workflowRunOpenHint} data-action="workflow-run-open" data-run={runId} onClick={() => open(runId)}>
          {body}
        </button>
      ) : (
        <div className={styles.card}>{body}</div>
      )}
    </div>
  );
}
