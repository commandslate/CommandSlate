import { ChevronDown } from "lucide-react";

import { Menu, MenuItem } from "./Menu.tsx";
import styles from "./Select.module.scss";

/** One of a few choices: a button that names the picked one and opens the rest. */
export function Select<T extends string>(props: {
  value: T;
  /** `hint` is a quiet second line in the open list. */
  options: { value: T; label: string; hint?: string }[];
  onChange: (value: T) => void;
  label: string;
  disabled?: boolean;
}) {
  const picked = props.options.find((o) => o.value === props.value);
  return (
    <Menu
      right
      trigger={(open, toggle) => (
        <button className={styles.select} aria-label={props.label} aria-haspopup="menu" aria-expanded={open} disabled={props.disabled} onClick={toggle}>
          <span className={styles.picked}>{picked?.label ?? props.value}</span>
          <ChevronDown size={14} />
        </button>
      )}
    >
      {(close) =>
        props.options.map((option) => (
          <MenuItem
            key={option.value}
            checked={option.value === props.value}
            hint={option.hint}
            onClick={() => {
              close();
              if (option.value !== props.value) props.onChange(option.value);
            }}
          >
            {option.label}
          </MenuItem>
        ))
      }
    </Menu>
  );
}
