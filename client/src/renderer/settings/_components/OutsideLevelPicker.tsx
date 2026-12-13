// `OutsideLevelPicker`: an outside agent's three levels as radios with their
// hints, as Settings' token dialog and the first sign-in's prompt offer them.
import { l10n } from "../../l10n.ts";
import type { OutsideLevel } from "../../store.ts";
import styles from "./OutsideLevelPicker.module.scss";

const t = l10n.outside;

/** Each level's name and what it allows, Read only first. */
export const OUTSIDE_LEVELS: { value: OutsideLevel; label: string; hint: string }[] = [
  { value: "read", label: t.levelReadOnly, hint: t.levelReadOnlyHint },
  { value: "ask", label: t.levelAskEachTime, hint: t.levelAskEachTimeHint },
  { value: "full", label: t.levelFullAccess, hint: t.levelFullAccessHint },
];

export function OutsideLevelPicker(props: { level: OutsideLevel; onChange: (level: OutsideLevel) => void; label?: string; name: string }) {
  return (
    <fieldset className={styles.levels} aria-label={props.label}>
      {OUTSIDE_LEVELS.map((each) => (
        <label key={each.value} className={styles.level}>
          <input
            type="radio"
            name={props.name}
            value={each.value}
            data-outside-level={each.value}
            checked={props.level === each.value}
            onChange={() => props.onChange(each.value)}
          />
          <span>{each.label}</span>
          <small>{each.hint}</small>
        </label>
      ))}
    </fieldset>
  );
}
