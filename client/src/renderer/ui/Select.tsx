import { ChevronDown } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { l10n } from "../l10n.ts";
import { Field } from "./Field.tsx";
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
  /** For a long list: a search field over the choices, which scroll under it at a capped height. */
  search?: boolean;
}) {
  const picked = props.options.find((o) => o.value === props.value);
  return (
    <Menu
      right
      bare={props.search}
      trigger={(open, toggle) => (
        <button className={styles.select} aria-label={props.label} aria-haspopup="menu" aria-expanded={open} disabled={props.disabled} onClick={toggle}>
          <span className={styles.picked}>{picked?.label ?? props.value}</span>
          <ChevronDown size={14} />
        </button>
      )}
    >
      {(close) =>
        props.search ? (
          <SearchList options={props.options} value={props.value} label={props.label} close={close} onChange={props.onChange} />
        ) : (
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
        )
      }
    </Menu>
  );
}

/** The choices under a search field: what is typed narrows them by label, and Enter picks the first left. */
function SearchList<T extends string>(props: { options: { value: T; label: string; hint?: string }[]; value: T; label: string; close: () => void; onChange: (value: T) => void }) {
  const [query, setQuery] = useState("");
  // The menu takes the focus as it opens, so the field asks for it a frame later: typing then searches at once.
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const frame = requestAnimationFrame(() => box.current?.querySelector("input")?.focus());
    return () => cancelAnimationFrame(frame);
  }, []);
  const wanted = query.trim().toLowerCase();
  const shown = wanted ? props.options.filter((o) => o.label.toLowerCase().includes(wanted)) : props.options;
  const pick = (value: T) => {
    props.close();
    if (value !== props.value) props.onChange(value);
  };
  return (
    <div className={styles.searchList}>
      <div className={styles.search} ref={box}>
        <Field aria-label={l10n.selectSearch(props.label)} placeholder={l10n.search} value={query} onChange={(e) => setQuery(e.target.value)} onKeyDown={(e) => e.key === "Enter" && wanted && !e.nativeEvent.isComposing && shown[0] && pick(shown[0].value)} />
      </div>
      <div className={styles.choices}>
        {shown.map((option) => (
          <MenuItem key={option.value} checked={option.value === props.value} hint={option.hint} onClick={() => pick(option.value)}>
            {option.label}
          </MenuItem>
        ))}
        {shown.length === 0 && <div className={styles.none}>{l10n.selectNoMatch}</div>}
      </div>
    </div>
  );
}
