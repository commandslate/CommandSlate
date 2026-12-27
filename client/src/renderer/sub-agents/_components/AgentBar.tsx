import { CircleStop } from "lucide-react";

import type { ChatSubAgent } from "../../../engine/wire.ts";
import { SubAgentLogo, useAgentMaker } from "../../chat/_components/SubAgentCard.tsx";
import { TodoList } from "../../chat/_components/TodoList.tsx";
import { facts, isRunning, naming } from "../../chat/_lib/subAgents.ts";
import { l10n } from "../../l10n.ts";
import { Button } from "../../ui/Button.tsx";
import styles from "./AgentBar.module.scss";

/** The steps of a long plan shown at once. */
const PLAN_WINDOW = 5;

/** Where a chat has its composer: an agent runs on its own, so its plan while it works, what runs it, how it stands, and Stop. */
export function AgentBar(props: { agent: ChatSubAgent; now: number; onStop?: () => void }) {
  const { agent } = props;
  const { model } = useAgentMaker(agent);
  const running = isRunning(agent.status);
  return (
    <div className={styles.bar} data-part="sub-agent-bar">
      {running && agent.todos && agent.todos.length > 0 && (
        <div className={styles.plan}>
          <TodoList todos={agent.todos} running window={PLAN_WINDOW} />
        </div>
      )}
      <div className={styles.line}>
        <SubAgentLogo agent={agent} size={18} />
        <span className={styles.text}>
          <span className={styles.name}>{[naming(agent).name, model, l10n.subAgentOnItsOwn].filter(Boolean).join(" · ")}</span>
          <span className={styles.facts}>{facts(agent, undefined, props.now).join(" · ")}</span>
        </span>
        {props.onStop && (
          <Button variant="subtle" title={l10n.subAgentStop} data-action="sub-agent-stop" onClick={props.onStop}>
            <CircleStop size={14} />
            {l10n.stopTurn}
          </Button>
        )}
      </div>
    </div>
  );
}
