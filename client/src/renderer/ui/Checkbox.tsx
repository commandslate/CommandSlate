import { Check, Minus } from "lucide-react";
import type { ReactNode } from "react";

import styles from "./Checkbox.module.scss";

/**
 * A tick box with its words beside it. "mixed" draws a dash, for a box that
 * ticks a group some of which is ticked; a click on it ticks them all.
 */
export function Checkbox(props: {
  checked: boolean | "mixed";
  onChange: (checked: boolean) => void;
  children?: ReactNode;
  disabled?: boolean;
  /** Why it cannot be ticked, or what ticking it does. */
  title?: string;
  "aria-label"?: string;
  "data-action"?: string;
}) {
  return (
    <button
      className={styles.checkbox}
      role="checkbox"
      aria-checked={props.checked}
      aria-label={props["aria-label"]}
      title={props.title}
      disabled={props.disabled}
      data-action={props["data-action"]}
      onClick={() => props.onChange(props.checked !== true)}
    >
      <span className={styles.box}>
        {props.checked === true && <Check size={12} strokeWidth={3} />}
        {props.checked === "mixed" && <Minus size={12} strokeWidth={3} />}
      </span>
      {props.children}
    </button>
  );
}
