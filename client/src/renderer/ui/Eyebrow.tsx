import type { ReactNode } from "react";

import styles from "./Eyebrow.module.scss";

/** A section's small capital label. */
export function Eyebrow(props: { children: ReactNode }) {
  return <span className={styles.eyebrow}>{props.children}</span>;
}
