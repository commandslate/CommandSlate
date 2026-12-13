import { ChevronRight, EyeOff, Sparkles } from "lucide-react";
import type { ReactNode } from "react";

import { l10n } from "../../l10n.ts";
import { duration } from "../../lib/time.ts";
import { cx } from "../../ui/cx.ts";
import { stepKind, verbOf } from "../_lib/steps.ts";
import type { LiveActivity } from "../_lib/timeline.ts";
import styles from "./TurnFold.module.scss";

/** What the live turn does, as the row reads it: "Thinking…", "Running `npm test`…". */
function activityText(activity: LiveActivity): ReactNode {
  if (activity.kind === "thinking") return l10n.turnFoldThinking;
  const { step } = activity;
  const verb = verbOf(step);
  if (!step.detail) return `${verb}…`;
  return (
    <>
      {verb} {stepKind(step) === "shell" ? <code className={styles.code}>{step.detail}</code> : step.detail}…
    </>
  );
}

/**
 * A turn's work folded behind one row: "Worked for 3m · 14 steps", or the
 * live turn's count. With [hidden] it counts the steps left out beside the
 * ones still in sight: "12 steps hidden". Live, it reads what the turn does
 * ([activity]) in place, so nothing comes and goes as the turn runs.
 */
export function TurnFold(props: {
  steps: number;
  worked?: number;
  live: boolean;
  hidden?: boolean;
  open: boolean;
  /** What the live turn does now; read only while [live]. */
  activity?: LiveActivity;
  onToggle: () => void;
}) {
  const { steps, worked, live, hidden } = props;
  const activity = live ? props.activity : undefined;
  const count = hidden
    ? props.open
      ? l10n.hiddenStepsHide(steps)
      : l10n.hiddenSteps(steps)
    : live
      ? l10n.turnFoldWorking(steps)
      : worked === undefined
        ? l10n.turnFoldWorked(steps)
        : l10n.turnFoldWorkedFor(steps, duration(worked));
  const Icon = hidden ? EyeOff : Sparkles;
  return (
    <button className={styles.fold} aria-expanded={props.open} data-action="turn-fold" data-hidden={hidden || undefined} data-live={live || undefined} onClick={props.onToggle}>
      <Icon size={14} className={styles.icon} />
      {activity ? (
        <span className={cx(styles.text, styles.live)} data-part="activity">
          {activityText(activity)}
          <span className={styles.count}>
            {" · "}
            {hidden ? l10n.hiddenSteps(steps) : l10n.turnFoldLiveCount(steps)}
          </span>
        </span>
      ) : (
        <span className={cx(styles.text, live && styles.live)}>{count}</span>
      )}
      <ChevronRight size={14} className={styles.chevron} />
    </button>
  );
}

/** Inside an open fold: the reads and searches, behind one row until asked for. */
export function RoutineSteps(props: { count: number; shown: boolean; onToggle: () => void }) {
  return (
    <button className={styles.routine} aria-expanded={props.shown} data-action="routine-steps" onClick={props.onToggle}>
      {props.shown ? l10n.routineStepsHide : l10n.routineStepsShow(props.count)}
    </button>
  );
}
