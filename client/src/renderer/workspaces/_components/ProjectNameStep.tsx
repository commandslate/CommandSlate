import { useEffect, useRef, useState } from "react";

import { l10n } from "../../l10n.ts";
import { suggestProjectNames } from "../../store.ts";
import { Refusal } from "../../ui/Text.tsx";
import styles from "./ProjectNameStep.module.scss";

const t = l10n.spaceSetup;

/**
 * New project's second step: what to call it, asked just before it is made
 * so its folder and repos take the name. The quick model's suggestions come
 * in as chips; the first fills the field until the operator types.
 */
export function ProjectNameStep(props: { brief: string; provider: string | undefined; name: string; refused: string | null; onName: (name: string) => void; onCreate: () => void }) {
  const [names, setNames] = useState<string[] | null>(null);
  const typed = useRef(false);
  const { brief, provider, onName } = props;
  useEffect(() => {
    let live = true;
    void suggestProjectNames(brief, provider).then((got) => {
      if (!live) return;
      setNames(got);
      if (!typed.current && got[0]) onName(got[0]);
    });
    return () => void (live = false);
  }, [brief, provider, onName]);
  return (
    <div className={styles.step}>
      <div className={styles.ask}>
        <span className={styles.question}>{t.nameStepTitle}</span>
        <span className={styles.about}>{t.nameStepAbout}</span>
      </div>
      <input
        autoFocus
        className={styles.name}
        data-field="project-name"
        placeholder={t.namePlaceholder}
        value={props.name}
        onChange={(e) => ((typed.current = true), onName(e.target.value))}
        onKeyDown={(e) => {
          if (e.key === "Enter" && props.name.trim()) props.onCreate();
        }}
      />
      <div className={styles.suggestions} aria-label={t.nameSuggestions} aria-busy={names === null}>
        {names === null ? (
          <span className={styles.thinking}>{t.nameSuggesting}</span>
        ) : (
          names.map((name) => (
            <button
              key={name}
              className={styles.chip}
              data-action="pick-project-name"
              aria-pressed={name === props.name.trim()}
              onClick={() => ((typed.current = true), onName(name))}
            >
              {name}
            </button>
          ))
        )}
      </div>
      {props.refused && <Refusal>{props.refused}</Refusal>}
    </div>
  );
}
