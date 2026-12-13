import { ChevronRight } from "lucide-react";
import { useState, type ReactNode } from "react";

import styles from "./StepRow.module.scss";

/**
 * The row every step in a work log shares: an icon, a verb, what it acted
 * on, something at the right, and a body that opens under it.
 */
export function StepRow(props: {
  icon: ReactNode;
  verb: string;
  detail?: string;
  /** Sits at the right of the row: a diff count, a failure mark. */
  trailing?: ReactNode;
  failed?: boolean;
  /** Always under the row, open or not. */
  extras?: ReactNode;
  /** What opens under the row; with none the row is not a button. */
  children?: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const opens = Boolean(props.children);
  return (
    <div data-failed={props.failed || undefined}>
      <button className={styles.row} aria-expanded={opens ? open : undefined} disabled={!opens} onClick={() => setOpen(!open)}>
        <span className={styles.icon}>{props.icon}</span>
        <span className={styles.verb}>{props.verb}</span>
        <span className={styles.detail}>{props.detail}</span>
        {props.trailing}
        {opens && <ChevronRight size={14} className={styles.chevron} />}
      </button>
      {props.extras}
      {open &&<div className={styles.body}>{props.children}</div>}
    </div>
  );
}
