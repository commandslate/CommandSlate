import type { ReactNode } from "react";

import { cx } from "../ui/cx.ts";
import { Count } from "../ui/Count.tsx";
import { SurfaceMark, type Surface } from "../ui/SurfaceMark.tsx";
import styles from "./NavRow.module.scss";

/**
 * A full-width row of the thread list: a page with its mark, its name and
 * how many it holds at its right, or an action with an icon of its own.
 */
export function NavRow(props: {
  current?: boolean;
  quiet?: boolean;
  mark?: Surface;
  icon?: ReactNode;
  count?: number;
  /** Small marks before the count: what the page covers here (the trackers a space shows). */
  trail?: ReactNode;
  disabled?: boolean;
  "data-action"?: string;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button className={cx(styles.row, props.quiet && styles.quiet)} aria-current={props.current} disabled={props.disabled} data-action={props["data-action"]} onClick={props.onClick}>
      {props.mark && <SurfaceMark surface={props.mark} />}
      {props.icon}
      <span className={styles.name}>{props.children}</span>
      {props.trail && <span className={styles.trail}>{props.trail}</span>}
      {props.count !== undefined && <Count value={props.count} />}
    </button>
  );
}
