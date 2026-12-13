import { createContext, useContext, type ReactNode } from "react";

import { cx } from "./cx.ts";
import styles from "./Panel.module.scss";

/** True inside a panel that two share, the thread and its deck: they draw no fill of their own. */
export const PanelJoin = createContext(false);

/** A square panel flush to its neighbours: the thread list, the view, the dock, the terminal panel. */
export function Panel(props: { as?: "aside" | "main" | "section"; className?: string; "data-density"?: string; children: ReactNode }) {
  const joined = useContext(PanelJoin);
  const Tag = props.as ?? "section";
  return (
    <Tag className={cx(styles.panel, joined && styles.joined, props.className)} data-joined={joined || undefined} data-density={props["data-density"]}>
      {props.children}
    </Tag>
  );
}
