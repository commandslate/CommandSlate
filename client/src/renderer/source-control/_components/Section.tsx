import { ChevronDown, ChevronRight } from "lucide-react";
import { useState, type ReactNode } from "react";

import { l10n } from "../../l10n.ts";
import { Eyebrow } from "../../ui/Eyebrow.tsx";
import styles from "./Section.module.scss";

/**
 * A section of the panel that folds: its label and count, the section's own
 * actions at the far right, and its rows while it is open.
 */
export function Section(props: { label: string; count: string | number; actions?: ReactNode; children: ReactNode }) {
  const [open, setOpen] = useState(true);
  return (
    <section>
      <div className={styles.head}>
        <button className={styles.fold} aria-expanded={open} title={open ? l10n.scCollapse : l10n.scExpand} onClick={() => setOpen(!open)}>
          {open ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
          <Eyebrow>{props.label}</Eyebrow>
          <span className={styles.count}>{props.count}</span>
        </button>
        {props.actions}
      </div>
      {open && props.children}
    </section>
  );
}
