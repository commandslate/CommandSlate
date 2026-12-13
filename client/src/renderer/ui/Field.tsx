import type { ComponentProps } from "react";

import { cx } from "./cx.ts";
import styles from "./Field.module.scss";

/** A one-line text field. */
export function Field(props: ComponentProps<"input">) {
  const { className, ...rest } = props;
  return <input {...rest} className={cx(styles.field, className)} />;
}
