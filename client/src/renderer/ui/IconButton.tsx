import type { ButtonHTMLAttributes } from "react";

import { cx } from "./cx.ts";
import styles from "./IconButton.module.scss";

/** A square button holding one icon; `aria-pressed` draws it as switched on. */
export function IconButton(props: ButtonHTMLAttributes<HTMLButtonElement>) {
  const { className, ...rest } = props;
  return <button {...rest} className={cx(styles.iconButton, className)} />;
}
