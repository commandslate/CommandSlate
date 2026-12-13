import { cx } from "./cx.ts";
import styles from "./Dot.module.scss";

export type DotState = "idle" | "working" | "done" | "error" | "waiting";

/** The status light: one colour per state, the same everywhere it is shown. */
export function Dot(props: { state?: DotState }) {
  return <i className={cx(styles.dot, styles[props.state ?? "idle"])} />;
}
