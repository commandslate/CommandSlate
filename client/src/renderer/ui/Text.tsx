import type { ReactNode } from "react";

import styles from "./Text.module.scss";

/** A quiet line inside a list: nothing here yet, or why a read failed. */
export function Note(props: { children: ReactNode }) {
  return <div className={styles.note}>{props.children}</div>;
}

/** What the engine said when it refused, in its own words. */
export function Refusal(props: { children: ReactNode }) {
  return <span className={styles.refusal}>{props.children}</span>;
}

/** Takes the slack in a row, pushing what follows to the far end. */
export function Spacer() {
  return <span className={styles.spacer} />;
}
