import type { LucideIcon } from "lucide-react";
import type { ReactNode } from "react";

import styles from "./EmptyState.module.scss";

/**
 * What a view shows when it has nothing: its mark (or a larger picture, `art`), a headline, a line under
 * it, and the one action that gets out of it. Every part but the box is optional.
 */
export function EmptyState(props: { icon?: LucideIcon; art?: ReactNode; headline?: string; children?: ReactNode; action?: ReactNode; "data-empty"?: string }) {
  const Icon = props.icon;
  return (
    <div className={styles.empty} data-empty={props["data-empty"]}>
      {Icon && (
        <span className={styles.mark} aria-hidden>
          <Icon size={20} strokeWidth={1.75} />
        </span>
      )}
      {props.art}
      {props.headline && <div className={styles.headline}>{props.headline}</div>}
      {props.children && <div className={styles.body}>{props.children}</div>}
      {props.action && <div className={styles.action}>{props.action}</div>}
    </div>
  );
}
