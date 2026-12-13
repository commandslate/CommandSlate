import { CircleAlert, CircleCheck, CirclePause, Pause, Pencil, Play, Target, X } from "lucide-react";
import { useMemo, useState, type KeyboardEvent } from "react";

import type { ThreadGoal } from "../../../engine/wire.ts";
import { l10n } from "../../l10n.ts";
import { duration, useNow } from "../../lib/time.ts";
import { IconButton } from "../../ui/IconButton.tsx";
import styles from "./GoalBar.module.scss";

/** What the operator does to a goal from its bar. */
export type GoalAction = { action: "pause" | "resume" | "clear" } | { action: "edit"; objective: string };

/** The goal's one line: the first line of the objective that says anything. */
function headline(objective: string): string {
  const line = objective.split("\n").find((l) => l.trim() !== "") ?? "";
  return line.trim().replace(/\s+/g, " ");
}

const MARKS = { pursuing: Target, paused: CirclePause, blocked: CircleAlert, complete: CircleCheck };

/**
 * The thread's goal above the composer: what it is, where it stands and how
 * long it has been worked on, with the line the agent or the engine left on
 * it, and the operator's pause, resume, edit and clear.
 */
export function GoalBar(props: { goal?: ThreadGoal; onChange?: (change: GoalAction) => void }) {
  const { goal } = props;
  const pursuing = goal?.status === "pursuing";
  const now = useNow(pursuing);
  // The engine read the clock when it answered; it runs on from there.
  const readAt = useMemo(() => Date.now(), [goal]);
  const [draft, setDraft] = useState<string | null>(null);

  if (!goal) return null;

  const elapsed = goal.elapsedMs + (pursuing ? Math.max(0, now - readAt) : 0);
  const Mark = MARKS[goal.status];
  const save = () => {
    const text = (draft ?? "").trim();
    if (text && text !== goal.objective) props.onChange?.({ action: "edit", objective: text });
    setDraft(null);
  };
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === "Enter" && !e.shiftKey) (e.preventDefault(), save());
    if (e.key === "Escape") setDraft(null);
  };

  return (
    <div className={styles.band}>
      <section className={styles.bar} data-goal={goal.status} aria-label={l10n.goalLabel}>
        <div className={styles.line}>
          <Mark size={14} className={styles.mark} />
          <span className={styles.status}>{l10n.goalStatus[goal.status]}</span>
          {draft === null ? (
            <span className={styles.objective} title={goal.objective}>
              {headline(goal.objective)}
            </span>
          ) : (
            <input className={styles.edit} autoFocus value={draft} aria-label={l10n.goalEdit} onChange={(e) => setDraft(e.target.value)} onKeyDown={onKeyDown} onBlur={save} />
          )}
          <span className={styles.elapsed}>{duration(elapsed)}</span>
          {props.onChange && draft === null && (
            <>
              {pursuing && (
                <IconButton title={l10n.goalPause} data-action="goal-pause" onClick={() => props.onChange?.({ action: "pause" })}>
                  <Pause size={14} />
                </IconButton>
              )}
              {(goal.status === "paused" || goal.status === "blocked") && (
                <IconButton title={l10n.goalResume} data-action="goal-resume" onClick={() => props.onChange?.({ action: "resume" })}>
                  <Play size={14} />
                </IconButton>
              )}
              {goal.status !== "complete" && (
                <IconButton title={l10n.goalEdit} data-action="goal-edit" onClick={() => setDraft(goal.objective)}>
                  <Pencil size={14} />
                </IconButton>
              )}
              <IconButton title={l10n.goalClear} data-action="goal-clear" onClick={() => props.onChange?.({ action: "clear" })}>
                <X size={14} />
              </IconButton>
            </>
          )}
        </div>
        {goal.note && <div className={styles.note}>{l10n.goalNote(goal.note)}</div>}
      </section>
    </div>
  );
}
