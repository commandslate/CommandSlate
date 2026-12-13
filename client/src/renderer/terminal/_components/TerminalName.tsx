import { useEffect, useState } from "react";

import { l10n } from "../../l10n.ts";
import { renameTerminal } from "../../store.ts";
import { Field } from "../../ui/Field.tsx";
import type { TerminalEntry } from "../TerminalPanel.tsx";
import styles from "./TerminalName.module.scss";

/** A terminal's name; a double click, or `renaming`, turns it into a field. Enter keeps the name, Escape drops it. */
export function TerminalName(props: { entry: TerminalEntry; renaming: boolean; onRenaming: (on: boolean) => void }) {
  const { entry } = props;
  const [typed, setTyped] = useState(entry.name);
  useEffect(() => {
    if (props.renaming) setTyped(entry.name);
  }, [props.renaming, entry.name]);

  if (!props.renaming) {
    return (
      <span className={styles.name} title={entry.cwd} onDoubleClick={() => props.onRenaming(true)}>
        {entry.name}
      </span>
    );
  }
  const keep = () => {
    if (typed.trim() !== entry.name) renameTerminal(entry.id, typed);
    props.onRenaming(false);
  };
  return (
    <Field
      autoFocus
      className={styles.field}
      aria-label={l10n.terminalRename}
      value={typed}
      data-field="terminal-name"
      onChange={(e) => setTyped(e.target.value)}
      onFocus={(e) => e.target.select()}
      onBlur={keep}
      onClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Enter") keep();
        if (e.key === "Escape") props.onRenaming(false);
      }}
    />
  );
}
