import { CircleStop } from "lucide-react";

import type { ChatSubAgent } from "../../../engine/wire.ts";
import { SubAgentCard, SubAgentLogo, useAgentMaker } from "../../chat/_components/SubAgentCard.tsx";
import { SubAgentMark } from "../../chat/_components/SubAgentLine.tsx";
import { elapsed, naming, preview, splitAnswer } from "../../chat/_lib/subAgents.ts";
import { l10n } from "../../l10n.ts";
import { HoverCard } from "../../ui/HoverCard.tsx";
import { IconButton } from "../../ui/IconButton.tsx";
import styles from "./AgentRow.module.scss";

/** One agent in the list: what runs it, what it was asked, how long and how it stands, over its model and what it is doing or found. */
export function AgentRow(props: { agent: ChatSubAgent; now: number; onOpen: () => void; onStop?: () => void }) {
  const { agent, now } = props;
  const { name, description } = naming(agent);
  const { model } = useAgentMaker(agent);
  const words = [model ?? (description && name), preview(agent, splitAnswer(agent).result)].filter(Boolean).join(" · ");
  return (
    <div className={styles.row} data-agent={agent.id}>
      <HoverCard side="left" card={() => <SubAgentCard agent={agent} />}>
        <button className={styles.open} data-action="sub-agent-pick" onClick={props.onOpen}>
          <span className={styles.logo}>
            <SubAgentLogo agent={agent} size={16} />
          </span>
          <span className={styles.text}>
            <span className={styles.head}>
              <span className={styles.title}>{description ?? name}</span>
              <span className={styles.time}>{elapsed(agent, now)}</span>
              <SubAgentMark status={agent.status} />
            </span>
            {words && <span className={styles.words}>{words}</span>}
          </span>
        </button>
      </HoverCard>
      {props.onStop && (
        <IconButton title={l10n.subAgentStop} aria-label={l10n.subAgentStop} data-action="sub-agent-stop" onClick={props.onStop}>
          <CircleStop size={15} />
        </IconButton>
      )}
    </div>
  );
}
