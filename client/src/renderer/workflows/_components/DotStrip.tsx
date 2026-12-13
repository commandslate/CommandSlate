import type { WorkflowAgent } from "../../../engine/wire.ts";
import styles from "./DotStrip.module.scss";

/**
 * One small square per agent: done grey, running blue, queued hollow,
 * failed red, wrapping onto more rows when the agents outrun the width. Once
 * the run is [settled], an agent still running reads as queued: it never
 * finished. No agents yet is one hollow square.
 */
export function DotStrip(props: { agents: WorkflowAgent[]; settled?: boolean }) {
  const { agents } = props;
  const state = (a: WorkflowAgent): string => (a.state === "running" && props.settled ? "queued" : a.state);
  return (
    <div className={styles.strip} data-part="workflow-dots">
      {agents.length === 0 ? <i className={styles.dot} data-state="queued" /> : agents.map((a, i) => <i key={a.agentId ?? `${a.label}:${i}`} className={styles.dot} data-state={state(a)} />)}
    </div>
  );
}
