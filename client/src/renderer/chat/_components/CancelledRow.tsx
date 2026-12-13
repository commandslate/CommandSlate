import { Ban } from "lucide-react";

import { l10n } from "../../l10n.ts";
import styles from "./CancelledRow.module.scss";

/** Where a stopped turn ended: quiet, since the operator stopped it. */
export function CancelledRow() {
  return (
    <div className={styles.row} data-message="cancelled">
      <Ban size={15} />
      <span>{l10n.turnCancelled}</span>
    </div>
  );
}
