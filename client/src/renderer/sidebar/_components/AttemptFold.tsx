// One task given to several agents at once (try1), as one row in a space's
// list: the agents' marks, the task's title and where the task stands as a
// whole, on a quiet line under it. A click opens the task on its Overview,
// whose tabs (AttemptStrip) move between its attempts.
import { l10n } from "../../l10n.ts";
import { ProviderLogo } from "../../providers/ProviderLogo.tsx";
import { openCompare, useStore } from "../../store.ts";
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
  const says = waiting ? t.foldNeedsYou : working > 0 ? t.foldWorking(working, attempts.length) : t.foldReady;
  const tone = waiting ? "needsYou" : working > 0 ? "working" : "ready";
  return (
    <button
      className={styles.head}
      aria-current={holdsCurrent}
      data-action="open-attempts"
      data-attempt-task={group}
      data-tone={tone}
      data-density={layout.density}
      onClick={() => (clearMarks(), openCompare(group))}
    >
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
  );
}
