// Elsewhere: one fold at the thread list's foot for the spaces not on
// screen. Its bar counts what waits on the operator in them, folded or not;
// opened, it scrolls through those spaces' heads with what waits there, then
// the plugins placed in the sidebar. The Archive is a fold of its own under it.
import { ChevronDown, ChevronRight, Layers } from "lucide-react";
import type { ReactNode } from "react";

import { l10n } from "../../l10n.ts";
import { Eyebrow } from "../../ui/Eyebrow.tsx";
import { Spacer } from "../../ui/Text.tsx";
import styles from "./Elsewhere.module.scss";

export function Elsewhere(props: {
  open: boolean;
  onToggle: () => void;
  /** How many rows wait on the operator in the other spaces. */
  waiting: number;
  /** The add-space button, at the bar's right. */
  add: ReactNode;
  /** The plugins placed in the sidebar, under the spaces. */
  plugins?: ReactNode;
  /** The other spaces' heads, each with what waits there under it. */
  children?: ReactNode;
}) {
  return (
    <div className={styles.elsewhere}>
      <div className={styles.head} data-elsewhere>
        <button className={styles.bar} aria-expanded={props.open} data-action="elsewhere" onClick={props.onToggle}>
          <Layers size={15} />
          <Eyebrow>{l10n.elsewhere}</Eyebrow>
          {props.waiting > 0 && (
            <span className={styles.waiting} title={l10n.elsewhereWaiting(props.waiting)} data-elsewhere-waiting={props.waiting}>
              {props.waiting}
            </span>
          )}
          <Spacer />
          {props.open ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
        </button>
        <span className={styles.add}>{props.add}</span>
      </div>
      {props.open && (
        <div className={styles.list} data-list="elsewhere">
          {props.children}
          {props.plugins}
        </div>
      )}
    </div>
  );
}
