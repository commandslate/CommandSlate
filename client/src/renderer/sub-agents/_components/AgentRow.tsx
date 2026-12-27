import { CircleStop } from "lucide-react";

import type { ChatSubAgent } from "../../../engine/wire.ts";
import { SubAgentMark } from "../../chat/_components/SubAgentLine.tsx";
import { facts, naming, preview, splitAnswer } from "../../chat/_lib/subAgents.ts";
import { l10n } from "../../l10n.ts";
import { IconButton } from "../../ui/IconButton.tsx";
import styles from "./AgentRow.module.scss";

/** One agent in the list: how it stands, what it was asked, its facts, and what it is doing or found. */
export function AgentRow(props: { agent: ChatSubAgent; now: number; onOpen: () => void; onStop?: () => void }) {
  const { agent, now } = props;
  const { name, description } = naming(agent);
  const words = preview(agent, splitAnswer(agent).result);
  return (
    <div className={styles.row} data-agent={agent.id}>
      <button className={styles.open} data-action="sub-agent-pick" onClick={props.onOpen}>
        <span className={styles.mark}>
          <SubAgentMark status={agent.status} />
        </span>
        <span className={styles.text}>
          <span className={styles.title}>{description ?? name}</span>
          <span className={styles.facts}>{facts(agent, undefined, now).join(" · ")}</span>
          {words && <span className={styles.words}>{words}</span>}
        </span>
      </button>
      {props.onStop && (
        <IconButton title={l10n.subAgentStop} aria-label={l10n.subAgentStop} data-action="sub-agent-stop" onClick={props.onStop}>
          <CircleStop size={15} />
        </IconButton>
      )}
    </div>
  );
}
