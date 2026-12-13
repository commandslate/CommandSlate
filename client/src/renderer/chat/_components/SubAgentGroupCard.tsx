import { Bot, ChevronDown } from "lucide-react";
import { useState } from "react";

import type { ChatMessage, ChatSubAgent } from "../../../engine/wire.ts";
import { l10n } from "../../l10n.ts";
import { duration, useNow } from "../../lib/time.ts";
import { IconButton } from "../../ui/IconButton.tsx";
import { isRunning, statusOf, useSubAgents } from "../_lib/subAgents.ts";
import { Shimmer } from "./Shimmer.tsx";
import { SubAgentCard } from "./SubAgentCard.tsx";
import styles from "./SubAgentGroupCard.module.scss";
import { SubAgentRow } from "./SubAgentRow.tsx";

/** From the first agent's start to now while any works, else to the last one's end. */
function groupElapsed(agents: ChatSubAgent[], working: boolean, now: number): string | undefined {
  const starts = agents.flatMap((a) => (a.startedAt === undefined ? [] : [a.startedAt]));
  if (starts.length === 0) return undefined;
  const ends = agents.flatMap((a) => (a.endedAt === undefined ? [] : [a.endedAt]));
  const until = working || ends.length === 0 ? now : Math.max(...ends);
  return duration(until - Math.min(...starts));
}

/**
 * Several sub-agents from one turn as one card: how many, how many still
 * work and for how long, then a row per agent, each a click from the
 * Agents window. Opened, each agent's own card, with its whole output.
 */
export function SubAgentGroupCard(props: { steps: ChatMessage[] }) {
  const { byMessage, open: openWindow } = useSubAgents();
  const [open, setOpen] = useState(false);
  const agents = props.steps.map((s) => byMessage.get(s.id));
  const statuses = props.steps.map((s, k) => statusOf(agents[k], s));
  const working = statuses.filter(isRunning).length;
  const failed = statuses.filter((s) => s === "failed").length;
  const known = agents.filter((a): a is ChatSubAgent => a !== undefined);
  const now = useNow(working > 0 && known.some((a) => a.startedAt !== undefined));
  const tone = working > 0 ? "working" : failed > 0 ? "error" : "done";
  const state = working > 0 ? l10n.subAgentGroupWorking(working) : failed > 0 ? l10n.subAgentGroupFailed(failed) : l10n.subAgentGroupAllFinished;
  const time = groupElapsed(known, working > 0, now);
  return (
    <div className={styles.group} data-item="sub-agent-group">
      <div className={styles.head} onClick={() => setOpen(!open)}>
        <span className={styles.mark}>
          <Bot size={14} />
        </span>
        <span className={styles.count}>{l10n.subAgentGroupCount(props.steps.length)}</span>
        <Shimmer active={working > 0} className={tone === "error" ? styles.stateFailed : styles.state}>
          {state}
        </Shimmer>
        {time && <span className={styles.time}>{time}</span>}
        <IconButton
          className={styles.chevron}
          aria-expanded={open}
          aria-label={l10n.subAgentGroupToggle}
          data-action="sub-agent-group-toggle"
          onClick={(e) => {
            e.stopPropagation();
            setOpen(!open);
          }}
        >
          <ChevronDown size={14} />
        </IconButton>
      </div>
      {open
        ? props.steps.map((s) => (
            <div key={s.id} className={styles.member}>
              <SubAgentCard step={s} grouped />
            </div>
          ))
        : props.steps.map((s, k) => {
            const agent = agents[k];
            return <SubAgentRow key={s.id} step={s} agent={agent} now={now} onClick={agent && (() => openWindow(agent.id))} />;
          })}
    </div>
  );
}
