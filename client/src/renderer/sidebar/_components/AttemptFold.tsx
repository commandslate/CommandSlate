// One task given to several agents at once (try1), as one row in a space's
// list: the agents' marks, the task's title and where the task stands as a
// whole, on a quiet line under it. A click opens the task's thread, where
// the strip over the chat (AttemptStrip) moves between its attempts.
// Compare opens the compare view on the task, which is where one is kept.
import { Columns3 } from "lucide-react";

import { l10n } from "../../l10n.ts";
import { ProviderLogo } from "../../providers/ProviderLogo.tsx";
import { getState, openCompare, selectThread, useStore } from "../../store.ts";
import { cx } from "../../ui/cx.ts";
import { clearMarks } from "../marks.ts";
import { useRowLayout } from "../rowLayout.ts";
import type { MateThread } from "../spaceList.ts";
import styles from "./AttemptFold.module.scss";

const t = l10n.attempts;

export function AttemptFold(props: {
  /** The task's lead row: its `attempts` are every open attempt. */
  row: MateThread;
  /** The thread on screen, which marks the row when it is one of the attempts. */
  current?: string;
}) {
  const { row } = props;
  const attempts = row.attempts ?? [];
  const group = row.thread.attemptGroup ?? "";
  const layout = useRowLayout();
  // The provider each attempt runs on, as the engine lists it once it has.
  const providers = useStore((s) => attempts.map((a) => s.threadRows[a.thread.id]?.model?.provider ?? a.thread.provider ?? "").join(" "));
  const holdsCurrent = attempts.some((a) => a.thread.id === props.current);
  const working = attempts.filter((a) => a.state === "working").length;
  const waiting = attempts.some((a) => a.state === "needsYou");
  const ready = working === 0 && !waiting;
  const says = waiting ? t.foldNeedsYou : working > 0 ? t.foldWorking(working, attempts.length) : t.foldReady;
  const tone = waiting ? "needsYou" : working > 0 ? "working" : "ready";
  // The attempt that waits on the operator, else the one last on screen, else the first.
  // One in a window of its own comes last: picking it only brings that window forward.
  const open = () => {
    clearMarks();
    const { threadId, popped } = getState();
    const here = attempts.filter((a) => !popped.includes(a.thread.id));
    const pick = here.find((a) => a.state === "needsYou") ?? here.find((a) => a.thread.id === threadId) ?? here[0] ?? attempts[0];
    if (pick) selectThread(pick.thread.id);
  };
  return (
    <div className={styles.head} data-attempt-task={group} data-current={holdsCurrent || undefined} data-tone={tone} data-density={layout.density}>
      <button className={styles.open} aria-current={holdsCurrent} data-action="open-attempts" onClick={open}>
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
  );
}
