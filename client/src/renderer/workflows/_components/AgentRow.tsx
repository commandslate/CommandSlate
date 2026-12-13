import type { WorkflowAgent, WorkflowRun } from "../../../engine/wire.ts";
import { l10n } from "../../l10n.ts";
import { resultLine } from "../_lib/result.ts";
import { agentDuration, agentTone, agentWord, tokenCount } from "../_lib/runs.ts";
import styles from "./AgentRow.module.scss";

/**
 * One agent: its label, its state and one line on what it is doing,
 * returned or failed with; tokens and time on the right, or under it when
 * narrow. One with a transcript opens its detail.
 */
export function AgentRow(props: { run: WorkflowRun; agent: WorkflowAgent; onOpen?: (agentId: string) => void }) {
  const { run, agent } = props;
  const tone = agentTone(run, agent);
  const said =
    agent.state === "running" && tone === "running"
      ? agent.activity
      : agent.state === "done"
        ? resultLine(agent.resultValue ?? agent.result)
        : agent.state === "failed"
          ? agent.error
          : undefined;
  const line = said?.trim().replace(/\n/g, " ");
  const took = agentDuration(agent);
  const numbers = [agent.tokens > 0 ? l10n.workflowTokens(tokenCount(agent.tokens)) : undefined, took].filter(Boolean).join(" · ");
  const content = (
    <div className={styles.row}>
      <span className={styles.label}>{agent.label}</span>
      <span className={styles.word} data-tone={tone ?? "queued"}>
        {agentWord(tone)}
      </span>
      {line && <span className={styles.line}>{line}</span>}
      {numbers && <span className={styles.numbers}>{numbers}</span>}
    </div>
  );
  const id = agent.agentId;
  if (!id || !run.hasFiles || !props.onOpen) return <div className={styles.frame}>{content}</div>;
  return (
    <button className={styles.frame} data-action="workflow-agent-open" data-agent={id} onClick={() => props.onOpen!(id)}>
      {content}
    </button>
  );
}
