import type { TextareaHTMLAttributes } from "react";

import { cx } from "./cx.ts";
import styles from "./TextArea.module.scss";

/** A text field of several lines. */
export function TextArea(props: TextareaHTMLAttributes<HTMLTextAreaElement>) {
  const { className, ...rest } = props;
  return <textarea rows={3} {...rest} className={cx(styles.area, className)} />;
}
