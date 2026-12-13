import type { ReactNode } from "react";

import type { ChatMessage, ChatSubAgent } from "../../../engine/wire.ts";
import { Dot } from "../../ui/Dot.tsx";
import { doing, dotState, elapsed, isRunning, naming, plainText, planProgress, reading, splitAnswer, statusOf, statusWord, tokensUsed } from "../_lib/subAgents.ts";
import { Shimmer } from "./Shimmer.tsx";
import styles from "./SubAgentRow.module.scss";

/**
 * One agent in the chat, always two lines so it never grows or shrinks as
 * it works: what it was asked, with its status at the right, then who it
 * is and what it is doing now, or its answer once done. A click opens it.
 */
export function SubAgentRow(props: { step: ChatMessage; agent?: ChatSubAgent; now: number; onClick?: () => void; end?: ReactNode }) {
  const { step, agent, now } = props;
  const status = statusOf(agent, step);
  const running = isRunning(status);
  const { name, description } = naming(agent, step);
  const { result } = splitAnswer(agent, step);
  const progress = running && agent ? planProgress(agent) : undefined;
  const line = running ? agent && doing(agent) : result && plainText(result);
  const who = [name, agent?.model].filter(Boolean).join(" · ");
  // What it has cost so far, beside how long it has taken, when the engine counts its tokens.
  const used = tokensUsed(agent);
  const figures = used && [used, agent && elapsed(agent, now)].filter(Boolean).join(" · ");
  return (
    <div className={styles.row} data-clickable={props.onClick ? "" : undefined} onClick={props.onClick}>
      <span className={styles.dot}>
        <Dot state={dotState(status)} />
      </span>
      <span className={styles.text}>
        <span className={styles.title}>{description ?? name}</span>
        <span className={styles.meta}>
          <span className={styles.who}>{who}</span>
          {progress && <span className={styles.progress}>{progress}</span>}
          {line && (
            <Shimmer active={running} className={styles.line}>
              {line}
            </Shimmer>
          )}
        </span>
      </span>
      {figures && <span className={styles.figures}>{figures}</span>}
      <span className={styles.word} data-state={dotState(status)}>
        {running && agent ? reading(agent, now) : statusWord(status)}
      </span>
      {props.end}
    </div>
  );
}
