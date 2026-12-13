import { l10n } from "../../l10n.ts";
import styles from "./SubAgentHeading.module.scss";

/** An agent's one header line: `Explore  what it was asked`, then its status, tool count, tokens and time. */
export function SubAgentHeading(props: {
  name: string;
  description?: string;
  /** Its status word, coloured by `state`. */
  word: string;
  state: string;
  tools: number;
  /** "1.2M tokens", when its use is counted. */
  tokens?: string;
  elapsed?: string;
  /** Lines the name and description may take before they cut. */
  lines?: number;
}) {
  const facts = [props.tools > 0 && l10n.subAgentTools(props.tools), props.tokens, props.elapsed].filter(Boolean).join(" · ");
  return (
    <div className={styles.heading}>
      <span className={styles.title} style={{ WebkitLineClamp: props.lines ?? 1 }}>
        <span className={styles.name}>{props.name}</span>
        {props.description && <span className={styles.description}>{props.description}</span>}
      </span>
      <span className={styles.status}>
        <span className={styles.word} data-state={props.state}>
          {props.word}
        </span>
        {facts && <span className={styles.facts}> · {facts}</span>}
      </span>
    </div>
  );
}
