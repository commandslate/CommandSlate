import { CornerDownRight } from "lucide-react";

import type { ChatMessage } from "../../../engine/wire.ts";
import { l10n } from "../../l10n.ts";
import { useStore } from "../../store.ts";
import { relayFrom } from "../_lib/subThreads.ts";
import { MessageActions } from "./MessageActions.tsx";
import styles from "./RelayMessage.module.scss";

/** What reached the agent from somewhere other than this composer: another agent, or the phone. */
export function RelayMessage(props: { message: ChatMessage }) {
  const { id, text, at } = props.message;
  const from = relayFrom(text);
  // A sub-thread's report to this chat's thread lives on the sub-threads card, not as a bubble.
  const report = useStore((s) => !!from && s.threads.some((t) => t.id === from.id && t.parentId === s.threadId));
  if (from && report) {
    return (
      <div className={styles.report} data-message="relay" data-sub-thread-report={from.id}>
        <CornerDownRight size={12} />
        <span className={styles.reportText}>{l10n.subThreadReported(from.title)}</span>
      </div>
    );
  }
  return (
    <div className={styles.row} data-message="relay">
      <div className={styles.card}>
        <div className={styles.from}>
          <CornerDownRight size={12} />
          {l10n.relayed}
        </div>
        {text}
      </div>
      <MessageActions id={id} text={text} at={at} align="right" />
    </div>
  );
}
