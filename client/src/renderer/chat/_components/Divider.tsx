import type { ReactNode } from "react";

import styles from "./Divider.module.scss";

/** A small centred line across the chat: a compaction, older messages left out, nothing yet. */
export function Divider(props: { children: ReactNode }) {
  return (
    <div className={styles.divider} role="separator">
      <span>{props.children}</span>
    </div>
  );
}
