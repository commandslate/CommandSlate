import { CircleCheck, Shrink } from "lucide-react";

import type { ChatMessage } from "../../../engine/wire.ts";
import { l10n } from "../../l10n.ts";
import styles from "./CompactionCard.module.scss";

/** The conversation being summarised to make room, and then that it was. */
export function CompactionCard(props: { message: ChatMessage }) {
  const running = props.message.compacting === true;
  return (
    <div className={styles.card} data-message="compaction" data-running={running || undefined}>
      <div className={styles.head}>
        {running ? <Shrink size={15} className={styles.icon} /> : <CircleCheck size={15} className={styles.done} />}
        <span className={styles.title}>{running ? l10n.compacting : l10n.compacted}</span>
      </div>
      <div className={styles.body}>{running ? l10n.compactingBody : l10n.compactedBody}</div>
    </div>
  );
}
