import { Check, ChevronRight, CircleStop, LoaderCircle, Minus, X } from "lucide-react";
import { useState } from "react";

import type { ChatMessage, ChatSubAgent } from "../../../engine/wire.ts";
import { l10n } from "../../l10n.ts";
import { useNow } from "../../lib/time.ts";
import type { DotState } from "../../ui/Dot.tsx";
import { HoverCard } from "../../ui/HoverCard.tsx";
import { dotState, elapsed, isRunning, linesKept, naming, preview, splitAnswer, statusOf, useSubAgents } from "../_lib/subAgents.ts";
import { Shimmer } from "./Shimmer.tsx";
import { SubAgentCard, SubAgentLogo } from "./SubAgentCard.tsx";
import styles from "./SubAgentLine.module.scss";
import { SubAgentOutput } from "./SubAgentOutput.tsx";

/** Where an agent stands, as one mark: turning while it works, then how it ended. */
export function SubAgentMark(props: { status: ChatSubAgent["status"]; size?: number }) {
  const { status, size = 13 } = props;
  const state: DotState = dotState(status);
  const Icon = isRunning(status) ? LoaderCircle : status === "finished" ? Check : status === "failed" ? X : status === "aborted" ? CircleStop : Minus;
  return <Icon size={size} className={styles.mark} data-state={state} aria-hidden />;
}

/**
 * A sub-agent as one line of the chat, the same height working or done:
 * the mark of what runs it, what it was asked, what it is doing now or what it found, how long it
 * took and how it stands. A click opens its conversation in the Agents
 * panel; where there is no panel for it, its result opens under the line.
 */
export function SubAgentLine(props: { agent?: ChatSubAgent; step?: ChatMessage }) {
  const { agent, step } = props;
  const { open: openPanel } = useSubAgents();
  const [opened, setOpened] = useState(false);
  const status = statusOf(agent, step);
  const running = isRunning(status);
  const now = useNow(running && agent?.startedAt !== undefined);
  const { name, description } = naming(agent, step);
  const { feed, result } = splitAnswer(agent, step);
  const words = preview(agent, result);
  const time = agent && elapsed(agent, now);
  const toPanel = agent && openPanel;
  return (
    <div data-item="sub-agent">
      <button
        className={styles.line}
        aria-expanded={toPanel ? undefined : opened}
        data-action="sub-agent-open"
        onClick={() => (toPanel ? openPanel(agent.id) : setOpened(!opened))}
      >
        <HoverCard card={() => <SubAgentCard agent={agent} step={step} />}>
          <span className={styles.who}>
            <SubAgentLogo agent={agent} step={step} />
            <span className={styles.title}>{description ?? name}</span>
          </span>
        </HoverCard>
        <Shimmer active={running} className={styles.preview}>
          {words}
        </Shimmer>
        {time && <span className={styles.time}>{time}</span>}
        <SubAgentMark status={status} />
        <ChevronRight size={14} className={styles.chevron} aria-hidden />
      </button>
      {!toPanel && opened && (
        <div className={styles.opened}>
          <SubAgentOutput brief={agent?.prompt} feed={feed} result={result} running={running} failed={status === "failed"} />
        </div>
      )}
    </div>
  );
}

/** One turn's sub-agents, a line each; past a few, the rest wait behind one more line. */
export function SubAgentLines(props: { steps: ChatMessage[] }) {
  const { steps } = props;
  const { byMessage, all } = useSubAgents();
  const [opened, setOpened] = useState(false);
  const statusAt = (s: ChatMessage) => statusOf(byMessage.get(s.id), s);
  const kept = all ? steps : linesKept(steps, statusAt);
  const folded = steps.filter((s) => !kept.includes(s));
  return (
    <div className={styles.lines}>
      {(opened ? steps : kept).map((s) => (
        <SubAgentLine key={s.id} step={s} agent={byMessage.get(s.id)} />
      ))}
      {folded.length > 0 && (
        <button className={styles.more} aria-expanded={opened} data-action="sub-agents-more" onClick={() => setOpened(!opened)}>
          <ChevronRight size={14} className={styles.chevron} aria-hidden />
          {opened ? l10n.subAgentsFewer : l10n.subAgentsMore(folded.length, folded.filter((s) => isRunning(statusAt(s))).length)}
        </button>
      )}
    </div>
  );
}

/**
 * How many sub-agents still work, as one line at the end of the chat, so
 * they stay in sight once their own lines have scrolled away. A click
 * opens them all in the Agents panel. [last] are the steps of the chat's
 * last row: their lines are here already.
 */
export function SubAgentsAtWork(props: { last?: ChatMessage[] }) {
  const { byMessage, open } = useSubAgents();
  const here = new Set(props.last?.map((s) => s.id));
  const working = [...byMessage.values()].filter((a) => isRunning(a.status));
  if (!open || working.every((a) => here.has(a.messageId!))) return null;
  return (
    <button className={styles.line} data-quiet="" data-part="sub-agents-at-work" data-action="sub-agents-open" onClick={() => open()}>
      <span className={styles.who}>
        <SubAgentLogo agent={working[0]} />
        <span className={styles.title}>{l10n.subAgentsAtWork(working.length)}</span>
      </span>
      <span className={styles.preview}>{working.map((a) => naming(a).description ?? naming(a).name).join(" · ")}</span>
      <SubAgentMark status="running" />
      <ChevronRight size={14} className={styles.chevron} aria-hidden />
    </button>
  );
}
