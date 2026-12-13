// The other threads a message refers to, one chip each: what the composer's
// `@` picked. Over the box a chip can be taken off; under a sent message it
// opens its thread. A chip is a pointer: the thread's history is never in the
// message, and the agent reads it only when it needs it.
import { MessageSquare, X } from "lucide-react";

import type { ThreadRef } from "../../../engine/wire.ts";
import { l10n } from "../../l10n.ts";
import styles from "./ThreadChips.module.scss";

export function ThreadChips(props: {
  refs: ThreadRef[];
  /** The composer's: a chip can be taken off. */
  onRemove?: (index: number) => void;
  /** A sent message's: a chip opens its thread. */
  onOpen?: (threadId: string) => void;
  /** Whether a thread is still there to open; every one is when this is absent. */
  canOpen?: (threadId: string) => boolean;
  align?: "right";
}) {
  if (props.refs.length === 0) return null;
  const { onOpen } = props;
  return (
    <ul className={styles.chips} data-align={props.align}>
      {props.refs.map((ref, index) => {
        const body = (
          <>
            <MessageSquare size={13} className={styles.icon} />
            <span className={styles.name}>{ref.title}</span>
          </>
        );
        const opens = onOpen !== undefined && (props.canOpen?.(ref.threadId) ?? true);
        return (
          <li key={ref.threadId} className={styles.chip} data-thread-ref={ref.threadId}>
            {opens ? (
              <button type="button" className={styles.open} title={l10n.threadRefs.open(ref.title)} data-action="open-thread-ref" onClick={() => onOpen(ref.threadId)}>
                {body}
              </button>
            ) : (
              <span className={styles.label} title={onOpen ? l10n.threadRefs.gone : ref.title} data-gone={onOpen !== undefined || undefined}>
                {body}
              </span>
            )}
            {props.onRemove && (
              <button type="button" className={styles.remove} title={l10n.threadRefs.remove} aria-label={l10n.threadRefs.removeNamed(ref.title)} data-action="remove-thread-ref" onClick={() => props.onRemove?.(index)}>
                <X size={12} />
              </button>
            )}
          </li>
        );
      })}
    </ul>
  );
}
