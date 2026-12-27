import { useState } from "react";

import type { OperatorQuestion } from "../../../engine/wire.ts";
import { phoneWords as t } from "../../l10n.ts";
import { useArmed } from "../_lib/useArmed.ts";
import styles from "./Card.module.scss";

type Answer = { dismissed: true } | { selected: string[]; freeText?: string };

/** A question the agent asked: its options, the operator's own words where it takes them, or leaving it to the agent. */
export function QuestionCard(props: { asked: OperatorQuestion; away: boolean; onAnswer: (answer: Answer) => Promise<boolean> }) {
  const { asked } = props;
  const [picked, setPicked] = useState<string[]>([]);
  const [words, setWords] = useState("");
  const [busy, setBusy] = useState(false);
  const off = !useArmed() || busy || props.away;
  const own = words.trim();
  const answer = (given: Answer) => {
    setBusy(true);
    void props.onAnswer(given).then((done) => !done && setBusy(false));
  };
  const pick = (label: string, on: boolean) => setPicked((was) => (asked.multi ? [...was.filter((l) => l !== label), ...(on ? [label] : [])] : [label]));
  return (
    <section className={styles.card} data-question={asked.requestId}>
      <h2>{asked.question}</h2>
      {asked.options.length > 0 && (
        <fieldset>
          <legend>{asked.multi ? t.pickAny : t.pickOne}</legend>
          {asked.options.map((option) => (
            <label key={option.label}>
              <input type={asked.multi ? "checkbox" : "radio"} name={asked.requestId} checked={picked.includes(option.label)} disabled={busy} onChange={(e) => pick(option.label, e.target.checked)} />
              <span>
                {option.label}
                {option.description && <small>{option.description}</small>}
              </span>
            </label>
          ))}
        </fieldset>
      )}
      {asked.allowFreeText && <textarea rows={2} value={words} disabled={busy} placeholder={t.ownWords} aria-label={t.ownWords} onChange={(e) => setWords(e.target.value)} />}
      <footer>
        <button className={styles.plain} disabled={off} data-action="dismiss" onClick={() => answer({ dismissed: true })}>
          {t.ownJudgement}
        </button>
        <button className={styles.main} disabled={off || (picked.length === 0 && !own)} data-action="answer" onClick={() => answer({ selected: picked, ...(own ? { freeText: own } : {}) })}>
          {t.answer}
        </button>
      </footer>
    </section>
  );
}
