import { l10n } from "../../l10n.ts";
import type { ChatWake } from "../../store.ts";
import styles from "./WakeWord.module.scss";

/**
 * A chat whose agent is on its way up: Waking…, which waits out a fast wake
 * before it shows. A sleeping chat says nothing here, since a message wakes
 * it either way; its thread's row carries the moon. A wake that failed
 * still says why.
 */
export function WakeWord(props: { wake?: ChatWake }) {
  if (props.wake?.state === "waking") {
    return (
      <span className={styles.word} data-wake="waking" role="status">
        {l10n.wake.waking}
      </span>
    );
  }
  if (props.wake?.state !== "asleep" || !props.wake.reason) return null;
  return (
    <span className={styles.word} data-wake="asleep">
      {props.wake.reason}
    </span>
  );
}
