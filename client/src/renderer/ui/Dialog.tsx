import type { ReactNode } from "react";
import { createPortal } from "react-dom";

import { cx } from "./cx.ts";
import styles from "./Dialog.module.scss";

/**
 * A titled dialog over a scrim, closed by a click outside it or Escape.
 * Portalled to the body, so it sits over the whole window: rendered in its
 * panel, the panel's stacking context let splitters and side bars paint over it.
 */
export function Dialog(props: {
  title: string;
  onClose: () => void;
  children: ReactNode;
  /** Room for a diff or a table; it sits higher too, since it is tall. */
  wide?: boolean;
  /** Nearly the whole window, for reading at length. */
  full?: boolean;
  /** What sits at the far right of the title's row. */
  actions?: ReactNode;
  /** A row of its own in place of the title's (the title still names the dialog to assistive tech). */
  head?: ReactNode;
  /** Its own look on top of the dialog's: a width, a padding. */
  className?: string;
}) {
  return createPortal(
    <div className={cx(styles.scrim, (props.wide || props.full) && styles.high)} onMouseDown={props.onClose}>
      <div
        className={cx(styles.dialog, props.wide && styles.wide, props.full && styles.full, props.className)}
        role="dialog"
        aria-label={props.title}
        onMouseDown={(e) => e.stopPropagation()}
        // Escape closes only the topmost of dialogs opened from one another.
        onKeyDown={(e) => e.key === "Escape" && (e.stopPropagation(), props.onClose())}
      >
        {props.head ?? (
          <div className={styles.head}>
            <h2 className={styles.title}>{props.title}</h2>
            {props.actions}
          </div>
        )}
        {props.children}
      </div>
    </div>,
    document.body,
  );
}

/** A dialog's explanation, under its title. */
export function DialogBody(props: { children: ReactNode }) {
  return <p className={styles.body}>{props.children}</p>;
}

/** A dialog's buttons, at its foot and to the right. */
export function DialogActions(props: { children: ReactNode }) {
  return <div className={styles.actions}>{props.children}</div>;
}
