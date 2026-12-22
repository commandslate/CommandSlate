// The inline field a thread group's name is typed in, where its bar stands:
// for New section, or Rename. Enter (or leaving it) keeps the name; Escape, or
// an empty name, cancels.
import { useRef, useState } from "react";

import { l10n } from "../../l10n.ts";
import { Field } from "../../ui/Field.tsx";
import styles from "./GroupFold.module.scss";

/** The longest name the engine keeps (thread_groups::NAME_MAX). */
const NAME_MAX = 60;

export function GroupNameField(props: { initial?: string; onDone: (name: string | null) => void }) {
  const [name, setName] = useState(props.initial ?? "");
  // Enter and Escape end it once: the blur their unmount brings says nothing more.
  const done = useRef(false);
  const finish = (value: string | null) => {
    if (done.current) return;
    done.current = true;
    props.onDone(value?.trim() ? value.trim() : null);
  };
  return (
    <div className={styles.naming} data-group-naming>
      <Field
        autoFocus
        value={name}
        maxLength={NAME_MAX}
        placeholder={l10n.threadGroup.namePlaceholder}
        aria-label={l10n.threadGroup.nameLabel}
        data-field="thread-group-name"
        onFocus={(e) => e.currentTarget.select()}
        onChange={(e) => setName(e.target.value)}
        onBlur={() => finish(name)}
        onKeyDown={(e) => {
          if (e.key === "Enter") finish(name);
          if (e.key === "Escape") {
            e.stopPropagation();
            finish(null);
          }
        }}
      />
    </div>
  );
}
