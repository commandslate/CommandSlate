import type { ButtonHTMLAttributes } from "react";

import styles from "./Button.module.scss";
import { cx } from "./cx.ts";

/**
 * A labelled button: outlined by default, filled for the main or the
 * destructive answer, a soft fill when subtle, bare when quiet. Large is for
 * a screen's last step, such as onboarding's Continue.
 */
export function Button(
  props: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: "primary" | "danger" | "subtle" | "quiet"; size?: "large" },
) {
  const { variant, size, className, ...rest } = props;
  return <button {...rest} className={cx(styles.button, variant && styles[variant], size && styles[size], className)} />;
}
