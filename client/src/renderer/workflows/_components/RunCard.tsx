import { ChevronDown, ChevronUp, CircleStop } from "lucide-react";
import { forwardRef, useState } from "react";

import type { WorkflowRun } from "../../../engine/wire.ts";
import { l10n } from "../../l10n.ts";
import { useNow } from "../../lib/time.ts";
import { IconButton } from "../../ui/IconButton.tsx";
import { agentsIn, runElapsed, stateLabel, summaryOf, tokenCount, unphased } from "../_lib/runs.ts";
import { DotStrip } from "./DotStrip.tsx";
import { PhaseTile } from "./PhaseTile.tsx";
import { ResultView } from "./ResultView.tsx";
import styles from "./RunCard.module.scss";

/** The script's log: its newest line, or every line when opened. */
function Log(props: { logs: string[] }) {
  const [whole, setWhole] = useState(false);
  const { logs } = props;
  const Chevron = whole ? ChevronUp : ChevronDown;
  return (
    <>
      <button className={styles.logHead} aria-expanded={whole} aria-label={whole ? l10n.workflowShowLess : l10n.workflowShowMore} data-action="workflow-log-toggle" onClick={() => setWhole(!whole)}>
        <span className={styles.eyebrow}>{l10n.workflowLog}</span>
        <span className={styles.logCount}>{logs.length}</span>
        <span className={styles.logLast}>{whole ? "" : logs.at(-1)}</span>
        <Chevron size={16} className={styles.chevron} />
      </button>
      {whole &&
        logs.map((line, i) => (
          <p key={i} className={styles.logLine}>
            {line}
          </p>
        ))}
    </>
  );
}

/**
 * One run in the Workflows tab: its name, where it is, time and tokens, a
 * Stop while it works, its phases (each with its agents behind a chevron),
 * its log, why it failed, and once settled, its result.
 */
export const RunCard = forwardRef<
  HTMLDivElement,
  {
    run: WorkflowRun;
    focused: boolean;
    isOpen: (phase: string) => boolean;
    onToggle: (phase: string) => void;
    onOpenAgent?: (agentId: string) => void;
    onStop?: () => void;
  }
>(function RunCard(props, ref) {
  const { run } = props;
  const running = run.status === "running";
  const now = useNow(running);
  const elapsed = runElapsed(run, now);
  const facts = [elapsed, run.totalTokens > 0 ? l10n.workflowTokens(tokenCount(run.totalTokens)) : undefined].filter((f): f is string => !!f);
  const summary = summaryOf(run);
  const result = run.resultValue ?? run.result;
  const failure = run.status === "failed" ? run.detail : undefined;
  const stoppable = running && run.canStop && props.onStop;
  const loose = unphased(run);
  return (
    <div ref={ref} className={styles.card} data-run={run.id} data-focused={props.focused || undefined} data-status={run.status}>
      <div className={styles.head} data-stoppable={stoppable ? true : undefined}>
        <i className={styles.pulse} data-status={run.status} />
        <span className={styles.name}>{run.name ?? l10n.workflowRunKind}</span>
        {stoppable && (
          <IconButton title={l10n.workflowStop} aria-label={l10n.workflowStop} data-action="workflow-stop" onClick={props.onStop}>
            <CircleStop size={15} />
          </IconButton>
        )}
      </div>
      <div className={styles.facts}>
        <span className={styles.state}>{stateLabel(run)}</span>
        {facts.map((f) => (
          <span key={f}>
            {"  ·  "}
            {f}
          </span>
        ))}
      </div>
      {summary && <p className={styles.summary}>{summary}</p>}
      <div className={styles.section}>
        {run.phases.map((phase) => {
          const agents = agentsIn(run, phase);
          if (agents.length === 0)
            // Not reached yet: dimmed, nothing to open.
            return (
              <div key={phase} className={styles.upNext}>
                <span>{l10n.workflowUpNext(phase)}</span>
                <i className={styles.hollow} />
              </div>
            );
          return <PhaseTile key={phase} run={run} title={phase} keyName={phase} agents={agents} open={props.isOpen(phase)} onToggle={() => props.onToggle(phase)} onOpenAgent={props.onOpenAgent} />;
        })}
        {loose.length > 0 && (
          <PhaseTile
            run={run}
            title={run.phases.length === 0 ? l10n.workflowRunAgents(loose.length) : l10n.workflowRunKind}
            keyName=""
            agents={loose}
            open={props.isOpen("")}
            onToggle={() => props.onToggle("")}
            onOpenAgent={props.onOpenAgent}
          />
        )}
        {run.agents.length === 0 && run.phases.length === 0 && (
          <div className={styles.dots}>
            <DotStrip agents={[]} settled={!running} />
          </div>
        )}
      </div>
      {run.logs.length > 0 && (
        <div className={styles.section}>
          <Log logs={run.logs} />
        </div>
      )}
      {failure && (
        <div className={styles.section}>
          <p className={styles.failure}>{failure}</p>
        </div>
      )}
      {!running && result !== undefined && result !== null && (
        <div className={styles.section}>
          <span className={styles.eyebrow}>{l10n.workflowResult}</span>
          <ResultView value={result} />
        </div>
      )}
    </div>
  );
});
