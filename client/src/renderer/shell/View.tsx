// The centre panel every view shares: a bar with the view's title, which
// the window drags by, then the view itself.
import { PanelLeft } from "lucide-react";
import type { ReactNode } from "react";

import { l10n } from "../l10n.ts";
import { POPPED_WINDOW, sidebarDocked, toggleSidebar, useStore } from "../store.ts";
import { cx } from "../ui/cx.ts";
import { IconButton } from "../ui/IconButton.tsx";
import { Panel } from "../ui/Panel.tsx";
import styles from "./View.module.scss";

export function View(props: {
  title: string;
  /** Drawn in the title's place when given, like the open thread's editable title; it handles its own overflow. */
  titleAs?: ReactNode;
  /** What stands before the title, like a bot's face. */
  icon?: ReactNode;
  sub?: string;
  /** What follows the sub on its line, like a thread's account chip. */
  caption?: ReactNode;
  actions?: ReactNode;
  ruled?: boolean;
  children: ReactNode;
}) {
  const sidebarOpen = useStore(sidebarDocked);
  const flown = useStore((s) => s.flyout === "sidebar");
  const mac = useStore((s) => s.machine?.platform === "darwin");
  return (
    <Panel as="main" className={styles.view}>
      <div className={cx(styles.bar, !sidebarOpen && mac && styles.underLights, POPPED_WINDOW && styles.titleFirst, props.ruled && styles.ruled)}>
        {/* A popped window has no thread list to bring back. */}
        {!sidebarOpen && !POPPED_WINDOW && (
          <IconButton title={l10n.toggleSidebar} aria-expanded={flown} data-action="sidebar-show" onClick={toggleSidebar}>
            <PanelLeft size={16} />
          </IconButton>
        )}
        {props.icon}
        <div className={styles.lead}>
          {props.titleAs ? <div className={styles.titleSlot}>{props.titleAs}</div> : <div className={styles.title}>{props.title}</div>}
          {props.caption ? (
            <div className={styles.caption}>
              {props.sub && <div className={styles.sub}>{props.sub}</div>}
              {props.caption}
            </div>
          ) : (
            props.sub && <div className={styles.sub}>{props.sub}</div>
          )}
        </div>
        {props.actions}
      </div>
      <div className={styles.card} data-card="view">{props.children}</div>
    </Panel>
  );
}
