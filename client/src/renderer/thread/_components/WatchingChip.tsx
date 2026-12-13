// The thread header's word while its agent's watch runs after the turn
// (watch1): the sidebar row's line, with the same still light.
import type { Watching } from "../../../engine/wire.ts";
import { l10n } from "../../l10n.ts";
import { useNow } from "../../lib/time.ts";
import { watchingWords } from "../../sidebar/rowStatus.ts";
import styles from "./WatchingChip.module.scss";

export function WatchingChip(props: { watching: Watching }) {
  const now = useNow(true);
  return (
    <span className={styles.chip} title={l10n.watching.hint} data-part="thread-watching">
      <i className={styles.light} />
      <span className={styles.text}>{watchingWords(props.watching, now)}</span>
    </span>
  );
}
