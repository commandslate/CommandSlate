import { Check, MessageCircleQuestion } from "lucide-react";
import { useEffect, useState, type KeyboardEvent } from "react";

import type { OperatorQuestion } from "../../../engine/wire.ts";
import { l10n } from "../../l10n.ts";
import { Button } from "../../ui/Button.tsx";
import { cx } from "../../ui/cx.ts";
import styles from "./Question.module.scss";

/** The operator's answer to a question: the labels picked, their own words, or neither when declined. */
export type QuestionAnswer = { dismissed?: boolean; selected?: string[]; freeText?: string };

/**
 * The question the agent asked with `ask_operator`: its options to pick
 * from, a line for the operator's own words, and a way to hand the choice
 * back to the agent.
 */
export function Question(props: { asked?: OperatorQuestion; onAnswer: (requestId: string, answer: QuestionAnswer) => Promise<void> }) {
  const asked = props.asked;
  const [picked, setPicked] = useState<string[]>([]);
  const [words, setWords] = useState("");
  const [busy, setBusy] = useState(false);

  // A new question starts with nothing picked.
  useEffect(() => {
    setPicked([]);
    setWords("");
    setBusy(false);
  }, [asked?.requestId]);

  if (!asked) return null;

  const canSubmit = !busy && (picked.length > 0 || words.trim() !== "");
  const answer = (given: QuestionAnswer) => {
    setBusy(true);
    void props.onAnswer(asked.requestId, given).finally(() => setBusy(false));
  };
  const submit = () => {
    if (canSubmit) answer({ selected: picked, freeText: words.trim() || undefined });
  };
  const pick = (label: string) =>
    setPicked((was) => {
      if (!asked.multi) return was.includes(label) ? [] : [label];
      return was.includes(label) ? was.filter((l) => l !== label) : [...was, label];
    });

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      submit();
    }
  };

  return (
    <div className={styles.band}>
      <section className={styles.card} data-question={asked.requestId} aria-label={l10n.questionLabel}>
        <header className={styles.head}>
          <MessageCircleQuestion size={15} className={styles.icon} />
          <span className={styles.title}>{asked.multi ? l10n.questionPickAny : l10n.questionPickOne}</span>
        </header>
        <p className={styles.words}>{asked.question}</p>
        {asked.options.length > 0 && (
          <ul className={styles.options} role={asked.multi ? "group" : "radiogroup"}>
            {asked.options.map((option, index) => {
              const on = picked.includes(option.label);
              return (
                <li key={option.label}>
                  <button
                    type="button"
                    role={asked.multi ? "checkbox" : "radio"}
                    aria-checked={on}
                    className={cx(styles.option, on && styles.on)}
                    data-option={option.label}
                    disabled={busy}
                    onClick={() => pick(option.label)}
                  >
                    <span className={styles.number}>{on ? <Check size={12} /> : index + 1}</span>
                    <span className={styles.text}>
                      <span className={styles.label}>{option.label}</span>
                      {option.description && <span className={styles.description}>{option.description}</span>}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
        {asked.allowFreeText && (
          <input
            className={styles.own}
            value={words}
            disabled={busy}
            placeholder={asked.options.length > 0 ? l10n.questionOther : l10n.questionType}
            aria-label={l10n.questionType}
            onChange={(e) => setWords(e.target.value)}
            onKeyDown={onKeyDown}
          />
        )}
        <footer className={styles.answers}>
          <Button variant="quiet" disabled={busy} data-action="dismiss" onClick={() => answer({ dismissed: true })}>
            {l10n.questionOwnJudgement}
          </Button>
          <Button variant="primary" disabled={!canSubmit} data-action="submit" onClick={submit}>
            {l10n.questionSubmit}
          </Button>
        </footer>
      </section>
    </div>
  );
}
