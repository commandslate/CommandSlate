import { l10n } from "../../l10n.ts";
import { shortDiffCount } from "../rowStatus.ts";
import styles from "./DiffCount.module.scss";

/** The lines a thread's commits add and remove, shortened past 10,000. */
export function DiffCount(props: { added: number; deleted: number }) {
  return (
    <span className={styles.diff} title={l10n.rowLinesChanged(props.added, props.deleted)} data-row-diff>
      <span className={styles.added}>{l10n.rowDiffAdded(shortDiffCount(props.added))}</span>
      <span className={styles.deleted}>{l10n.rowDiffDeleted(shortDiffCount(props.deleted))}</span>
    </span>
  );
}
