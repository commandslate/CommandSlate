import { ChevronDown, ChevronRight, CircleStop } from "lucide-react";
import { useState } from "react";

import type { ChatBackgroundWork } from "../../../engine/wire.ts";
import { BackgroundWorkOutput } from "../../chat/_components/BackgroundWorkStrip.tsx";
import { l10n } from "../../l10n.ts";
import { IconButton } from "../../ui/IconButton.tsx";
import { isRunning, taskTime } from "../_lib/tasks.ts";
import styles from "./TaskRow.module.scss";

/** How a task stands beside its name, when that is worth a word: what holds the thread working, what was left up, how it went wrong. */
function standing(task: ChatBackgroundWork): { words: string; hint?: string } | null {
  if (task.status === "failed") return { words: l10n.backgroundTasks.failed(task.exitCode) };
  if (task.status === "stopped") return { words: l10n.backgroundTasks.stopped };
  if (task.status !== "running") return null;
  return task.awaited ? { words: l10n.backgroundTasks.awaited, hint: l10n.backgroundTasks.awaitedHint } : { words: l10n.backgroundTasks.leftUp, hint: l10n.backgroundTasks.leftUpHint };
}

/**
 * One background command or monitor: what it is and how long it has run or
 * ran. Opened, its command and its output, read again while it runs.
 * [onStop] answers whether the engine took the stop.
 */
export function TaskRow(props: { threadId?: string; task: ChatBackgroundWork; now: number; onStop?: (id: string) => Promise<boolean> }) {
  const { threadId, task, onStop } = props;
  const [open, setOpen] = useState(false);
  const [stopFailed, setStopFailed] = useState(false);
  const says = standing(task);
  const Chevron = open ? ChevronDown : ChevronRight;
  return (
    <div className={styles.task} data-part="background-task" data-status={task.status} data-awaited={task.awaited || undefined}>
      <div className={styles.head}>
        <button type="button" className={styles.open} aria-expanded={open} data-action="background-task-open" onClick={() => setOpen(!open)}>
          <span className={styles.label}>{task.label}</span>
          <Chevron size={13} className={styles.chevron} />
          {says && (
            <span className={styles.standing} title={says.hint}>
              {says.words}
            </span>
          )}
          <span className={styles.time}>{taskTime(task, props.now)}</span>
        </button>
        {onStop && isRunning(task) && task.canStop && (
          <IconButton title={l10n.watching.stop(task.label)} aria-label={l10n.watching.stop(task.label)} data-action="background-task-stop" onClick={() => void onStop(task.id).then((ok) => setStopFailed(!ok))}>
            <CircleStop size={15} />
          </IconButton>
        )}
      </div>
      {open && (
        <div className={styles.body}>
          {task.command && <code className={styles.command}>{task.command}</code>}
          {stopFailed && <span className={styles.refused}>{l10n.watching.stopFailed}</span>}
          {threadId && task.hasOutput ? <BackgroundWorkOutput threadId={threadId} work={task} /> : <span className={styles.quiet}>{l10n.watching.noOutput}</span>}
        </div>
      )}
    </div>
  );
}
