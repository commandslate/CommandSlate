import type { ButtonHTMLAttributes } from "react";

import { cx } from "../ui/cx.ts";
import styles from "./CiButton.module.scss";

/**
 * The compact action Checks and Pull requests share: `fix` is the soft red
 * key that hands a failure to an agent, the rest are quiet until hovered.
 * `icon` alone draws it square, for Log and Open beside a check; `small` is
 * the size down a check's own line takes.
 */
export function CiButton(props: ButtonHTMLAttributes<HTMLButtonElement> & { tone?: "fix"; icon?: boolean; small?: boolean }) {
  const { tone, icon, small, className, ...rest } = props;
  return <button type="button" {...rest} className={cx(styles.button, icon && styles.icon, small && styles.small, className)} data-tone={tone} />;
}
