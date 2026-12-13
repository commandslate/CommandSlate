import { ChevronDown, Network } from "lucide-react";
import { useState } from "react";

import type { ChatMessage } from "../../../engine/wire.ts";
import { l10n } from "../../l10n.ts";
import { IconButton } from "../../ui/IconButton.tsx";
import { Markdown } from "./Markdown.tsx";
import { MessageActions } from "./MessageActions.tsx";
import styles from "./BroughtCard.module.scss";

/**
 * Where the operator made the thread a coordinator while its agent was on a
 * turn: the engine sent the coordinator's instructions into that turn. It
 * sits at the right, as the operator's own doing, folded to one line; the
 * chevron opens the instructions the agent was given.
 */
export function MadeCoordinatorCard(props: { message: ChatMessage }) {
  const { message } = props;
  const [open, setOpen] = useState(false);
  return (
    <div className={styles.row} data-message="relay" data-made-coordinator="">
      <section className={styles.card}>
        <div className={styles.head}>
          <Network size={13} className={styles.mark} />
          <span className={styles.from}>{l10n.madeCoordinatorCard}</span>
          <span className={styles.summary}>{open ? "" : l10n.madeCoordinatorCardSummary}</span>
          <IconButton
            aria-label={open ? l10n.madeCoordinatorCardCollapse : l10n.madeCoordinatorCardExpand}
            aria-expanded={open}
            className={styles.chevron}
            data-action="made-coordinator-toggle"
            onClick={() => setOpen(!open)}
          >
            <ChevronDown size={14} />
          </IconButton>
        </div>
        {open && (
          <div className={styles.body}>
            <Markdown text={message.text} />
          </div>
        )}
      </section>
      <MessageActions id={message.id} text={message.text} at={message.at} align="right" />
    </div>
  );
}
