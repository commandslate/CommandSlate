import { useEffect, useRef } from "react";

import { l10n } from "../../l10n.ts";
import { cx } from "../../ui/cx.ts";
import styles from "./SlashList.module.scss";

/** One line of the list: a command, or a value one of its arguments takes. */
export type SlashRow = { id: string; name: string; hint?: string; description: string; source?: string };

/**
 * The commands a `/` at the start of a message could mean, or the values
 * the argument being typed can take, hung over the box. The box keeps the
 * caret and the keys; this draws and takes a click.
 */
export function SlashList(props: { rows: SlashRow[]; highlight: number; onHighlight: (index: number) => void; onPick: (index: number) => void; label?: string }) {
  const lit = useRef<HTMLDivElement>(null);
  // The arrow keys can walk past what shows. The scroll's own result is not a cleanup.
  useEffect(() => {
    lit.current?.scrollIntoView({ block: "nearest" });
  }, [props.highlight]);
  return (
    <div className={styles.list} role="listbox" aria-label={props.label ?? l10n.slashCommands} data-slash-commands>
      {props.rows.length === 0 && <div className={styles.none}>{l10n.slashNone}</div>}
      {props.rows.map((row, index) => (
        <div
          key={row.id}
          ref={index === props.highlight ? lit : undefined}
          className={cx(styles.row, index === props.highlight && styles.lit)}
          role="option"
          aria-selected={index === props.highlight}
          data-slash={row.id}
          onMouseEnter={() => props.onHighlight(index)}
          // The box must not lose the caret to the click.
          onMouseDown={(event) => (event.preventDefault(), props.onPick(index))}
        >
          <span className={styles.name}>{row.name}</span>
          {row.hint && <span className={styles.hint}>{row.hint}</span>}
          <span className={styles.description}>{row.description}</span>
          {row.source && <span className={styles.source}>{row.source}</span>}
        </div>
      ))}
    </div>
  );
}
