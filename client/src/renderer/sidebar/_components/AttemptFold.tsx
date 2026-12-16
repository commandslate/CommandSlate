// One task given to several agents at once (try1), as one row in a space's
// list: the agents' marks, the task's title and where the task stands as a
// whole, on a quiet line under it. Its attempts are folded away until the
// operator opens it, or one of them is the thread on screen; open, each is
// an ordinary thread row named by its model. Compare opens the compare view
// on the task, which is where one is kept.
import { ChevronDown, ChevronRight, Columns3 } from "lucide-react";
import { useState, type ReactNode } from "react";

import { l10n } from "../../l10n.ts";
import { ProviderLogo } from "../../providers/ProviderLogo.tsx";
import { openCompare, useStore } from "../../store.ts";
import { cx } from "../../ui/cx.ts";
import { useRowLayout } from "../rowLayout.ts";
import type { AttemptRow, MateThread } from "../spaceList.ts";
import styles from "./AttemptFold.module.scss";

const t = l10n.attempts;

export function AttemptFold(props: {
  /** The task's lead row: its `attempts` are every open attempt. */
  row: MateThread;
  /** The thread on screen, which opens the fold when it is one of the attempts. */
  current?: string;
  /** One attempt's row, with its sub-threads under it. */
  attempt: (row: AttemptRow) => ReactNode;
}) {
  const { row } = props;
  const attempts = row.attempts ?? [];
  const group = row.thread.attemptGroup ?? "";
  const [toggled, setToggled] = useState<boolean | null>(null);
  const layout = useRowLayout();
  // The provider each attempt runs on, as the engine lists it once it has.
  const providers = useStore((s) => attempts.map((a) => s.threadRows[a.thread.id]?.model?.provider ?? a.thread.provider ?? "").join(" "));
  const holdsCurrent = attempts.some((a) => a.thread.id === props.current);
  const open = toggled ?? holdsCurrent;
  const working = attempts.filter((a) => a.state === "working").length;
  const waiting = attempts.some((a) => a.state === "needsYou");
  const ready = working === 0 && !waiting;
  const says = waiting ? t.foldNeedsYou : working > 0 ? t.foldWorking(working, attempts.length) : t.foldReady;
  const tone = waiting ? "needsYou" : working > 0 ? "working" : "ready";
  return (
    <div className={styles.task} data-attempt-task={group} data-attempt-fold={open ? "open" : "folded"}>
      <div className={cx(styles.head, holdsCurrent && !open && styles.holdsCurrent)} data-tone={tone} data-density={layout.density}>
        <button
          className={styles.toggle}
          aria-expanded={open}
          aria-label={open ? t.hideAttempts : t.showAttempts}
          title={open ? t.hideAttempts : t.showAttempts}
          data-action="attempts-fold"
          onClick={() => setToggled(!open)}
        >
          <span className={styles.chevron}>{open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}</span>
          <span className={styles.stack} aria-hidden>
            {providers.split(" ").map((p, i) => (
              <ProviderLogo key={i} id={p} size={13} />
            ))}
          </span>
          <span className={styles.words}>
            <span className={cx(styles.title, working > 0 && styles.busy)}>{row.thread.title || l10n.untitled}</span>
            <span className={styles.says} data-attempt-says={tone}>
              {says}
              <span className={styles.count}>{` · ${t.foldAttempts(attempts.length)}`}</span>
            </span>
          </span>
        </button>
        <button
          className={cx(styles.compare, ready && styles.compareReady)}
          title={t.dialogTitle}
          aria-label={t.dialogTitle}
          data-action="compare-attempts"
          onClick={() => openCompare(group)}
        >
          <Columns3 size={13} />
        </button>
      </div>
      {open && (
        <div className={styles.attempts} data-attempt-list>
          {attempts.map((a) => (
            <div key={a.thread.id}>{props.attempt(a)}</div>
          ))}
        </div>
      )}
    </div>
  );
}
