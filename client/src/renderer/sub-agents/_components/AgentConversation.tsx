import { ArrowLeft, CircleStop } from "lucide-react";
import { useLayoutEffect, useRef } from "react";

import type { ChatSubAgent } from "../../../engine/wire.ts";
import { SubAgentMark } from "../../chat/_components/SubAgentLine.tsx";
import { SubAgentOutput } from "../../chat/_components/SubAgentOutput.tsx";
import { TodoList } from "../../chat/_components/TodoList.tsx";
import { facts, isRunning, naming, splitAnswer } from "../../chat/_lib/subAgents.ts";
import { l10n } from "../../l10n.ts";
import { IconButton } from "../../ui/IconButton.tsx";
import styles from "./AgentConversation.module.scss";

/** This close to the end still reads as at it. */
const AT_END_WITHIN = 40;

/**
 * One agent's conversation, to read: what it was asked, its plan, what it
 * did and said, and its result. A working agent's opens at the newest line
 * and follows it until the operator scrolls up; an ended one's opens at
 * the top.
 */
export function AgentConversation(props: { agent: ChatSubAgent; now: number; onBack: () => void; onStop?: () => void }) {
  const { agent } = props;
  const { name, description } = naming(agent);
  const { feed, result } = splitAnswer(agent);
  const running = isRunning(agent.status);
  const scroller = useRef<HTMLDivElement>(null);
  const following = useRef(running);
  useLayoutEffect(() => {
    const el = scroller.current;
    if (el && following.current) el.scrollTop = el.scrollHeight;
  }, [agent]);
  return (
    <div className={styles.page} data-part="sub-agent-conversation" data-agent={agent.id}>
      <header className={styles.head}>
        <IconButton title={l10n.subAgentsBack} aria-label={l10n.subAgentsBack} data-action="sub-agents-back" onClick={props.onBack}>
          <ArrowLeft size={15} />
        </IconButton>
        <SubAgentMark status={agent.status} />
        <h3 className={styles.title}>{description ?? name}</h3>
        {props.onStop && (
          <IconButton title={l10n.subAgentStop} aria-label={l10n.subAgentStop} data-action="sub-agent-stop" onClick={props.onStop}>
            <CircleStop size={15} />
          </IconButton>
        )}
      </header>
      <div
        className={styles.scroll}
        ref={scroller}
        onScroll={(e) => {
          const el = e.currentTarget;
          following.current = el.scrollHeight - el.scrollTop - el.clientHeight < AT_END_WITHIN;
        }}
      >
        <p className={styles.facts}>{facts(agent, undefined, props.now).join(" · ")}</p>
        {agent.todos && agent.todos.length > 0 && <TodoList todos={agent.todos} running={running} />}
        <SubAgentOutput brief={agent.prompt} feed={feed} result={result} running={running} failed={agent.status === "failed"} />
      </div>
    </div>
  );
}
