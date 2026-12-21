// One task given to several agents at once (try1), as one row in a space's
// list: a thread row's own lines, with the agents' marks where one provider's
// goes and where the task stands as its state. A click opens the task on its
// Overview, whose tabs (AttemptStrip) move between its attempts.
import { l10n } from "../../l10n.ts";
import { openCompare, useStore } from "../../store.ts";
import { attemptsSay } from "../attemptsSay.ts";
import { clearMarks } from "../marks.ts";
import { useRowFill } from "../rowFill.ts";
import { useRowLayout } from "../rowLayout.ts";
import { rowWord } from "../rowStatus.ts";
import type { MateThread } from "../spaceList.ts";
import styles from "../ThreadRow.module.scss";
import { RowLines } from "./RowLines.tsx";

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
  const fill = useRowFill();
  // The provider each attempt runs on, as the engine lists it once it has.
  const providers = useStore((s) => attempts.map((a) => s.threadRows[a.thread.id]?.model?.provider ?? a.thread.provider ?? "").join(" "));
  const standing = attemptsSay(attempts);
  const open = () => (clearMarks(), openCompare(group));
  return (
    <div
      className={styles.row}
      role="button"
      tabIndex={0}
      aria-current={attempts.some((a) => a.thread.id === props.current)}
      data-action="open-attempts"
      data-attempt-task={group}
      data-tone={standing.tone === "working" ? undefined : standing.tone}
      data-density={layout.density}
      data-fill={fill}
      onClick={open}
      onKeyDown={(e) => e.key === "Enter" && open()}
    >
      <RowLines
        layout={layout}
        facts={{
          title: row.thread.title || l10n.untitled,
          providers: providers.split(" "),
          attempts: standing,
          busy: attempts.some((a) => a.state === "working"),
          needsYou: standing.tone === "needsYou",
          status: rowWord(undefined, undefined),
        }}
      />
    </div>
  );
}
