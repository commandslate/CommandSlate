import type { ReactNode } from "react";

import { cx } from "../../ui/cx.ts";
import styles from "./Shimmer.module.scss";

/** Text a band of light crosses while `active`, so live work is seen to be alive. */
export function Shimmer(props: { active?: boolean; className?: string; children: ReactNode }) {
  return <span className={cx(props.className, props.active === false ? styles.still : styles.shimmer)}>{props.children}</span>;
}
