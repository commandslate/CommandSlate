import { ChevronDown, Expand } from "lucide-react";
import { useState } from "react";

import type { ChatMessage } from "../../../engine/wire.ts";
import { l10n } from "../../l10n.ts";
import { useNow } from "../../lib/time.ts";
import { IconButton } from "../../ui/IconButton.tsx";
import { isRunning, splitAnswer, statusOf, useSubAgents } from "../_lib/subAgents.ts";
import styles from "./SubAgentCard.module.scss";
import { SubAgentOutput } from "./SubAgentOutput.tsx";
import { SubAgentRow } from "./SubAgentRow.tsx";

/**
 * A sub-agent the agent started, where its spawning call was: one quiet
 * card holding its two-line row (what it was asked, who it is, what it is
 * doing or what it found), the same height working or done. Opened, its
 * brief, log and answer under the row. In a group it sits in the group's
 * card, without one of its own.
 */
export function SubAgentCard(props: { step: ChatMessage; grouped?: boolean }) {
  const { byMessage, open: openWindow } = useSubAgents();
  const agent = byMessage.get(props.step.id);
  const status = statusOf(agent, props.step);
  const running = isRunning(status);
  const now = useNow(running && agent?.startedAt !== undefined);
  const [open, setOpen] = useState(false);
  const { feed, result } = splitAnswer(agent, props.step);
  return (
    <div className={styles.card} data-item="sub-agent" data-grouped={props.grouped || undefined}>
      <SubAgentRow
        step={props.step}
        agent={agent}
        now={now}
        onClick={() => setOpen(!open)}
        end={
          <span className={styles.actions}>
            {agent && (
              <IconButton
                title={l10n.subAgentOpenAll}
                aria-label={l10n.subAgentOpenAll}
                onClick={(e) => {
                  e.stopPropagation();
                  openWindow(agent.id);
                }}
              >
                <Expand size={13} />
              </IconButton>
            )}
            <IconButton
              className={styles.chevron}
              aria-expanded={open}
              aria-label={l10n.subAgentToggle}
              data-action="sub-agent-toggle"
              onClick={(e) => {
                e.stopPropagation();
                setOpen(!open);
              }}
            >
              <ChevronDown size={14} />
            </IconButton>
          </span>
        }
      />
      {open && (
        <div className={styles.opened}>
          <SubAgentOutput flat brief={agent?.prompt} feed={feed} result={result} running={running} failed={status === "failed"} />
        </div>
      )}
    </div>
  );
}
