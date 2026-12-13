import { Split } from "lucide-react";

import type { ChatMessage } from "../../../engine/wire.ts";
import { l10n } from "../../l10n.ts";
import { selectThread, useStore } from "../../store.ts";
import styles from "./ForkMarker.module.scss";

/**
 * The line in a fork's conversation where its own turns begin: everything
 * above it was copied from the thread it names, which it links to while
 * that thread is still there.
 */
export function ForkMarker(props: { from: NonNullable<ChatMessage["forkedFrom"]> }) {
  const { from } = props;
  const there = useStore((s) => s.threads.some((t) => t.id === from.threadId));
  return (
    <div className={styles.marker} role="separator" data-message="fork-marker" data-forked-from={from.threadId}>
      <span className={styles.words}>
        <Split size={12} className={styles.mark} />
        <span className={styles.text}>{l10n.fork.marker(from.title)}</span>
        {there && (
          <button className={styles.link} data-action="open-forked-from" onClick={() => selectThread(from.threadId)}>
            {l10n.fork.markerOpen}
          </button>
        )}
      </span>
    </div>
  );
}
