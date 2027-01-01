// The deck's Background tasks tab: every command and monitor the open
// thread's chat ran in the background, the running ones first, then the
// finished under a fold. A running one says whether the agent waits on it
// (the thread is working for it) or left it up (it is not). The line over
// the composer opens the tab.
//
// The engine keeps the list (`backgroundTasks`); `_lib/tasks.ts` words a
// task and keeps what the operator cleared.
import { ChevronDown, ChevronRight, Trash2 } from "lucide-react";
import { useMemo, useState } from "react";

import type { ChatBackgroundWork } from "../../engine/wire.ts";
import { l10n } from "../l10n.ts";
import { useNow } from "../lib/time.ts";
import { stopBackgroundWork, useStore } from "../store.ts";
import { IconButton } from "../ui/IconButton.tsx";
import { TaskRow } from "./_components/TaskRow.tsx";
import { clearTasks, splitTasks, useClearedTasks } from "./_lib/tasks.ts";
import styles from "./BackgroundTasks.module.scss";

/** The tab's body, for whichever tasks it is given. */
export function BackgroundTasksPanel(props: { threadId?: string; tasks: readonly ChatBackgroundWork[]; onStop?: (id: string) => Promise<boolean> }) {
  const { threadId, tasks } = props;
  const cleared = useClearedTasks();
  const { running, finished } = useMemo(() => splitTasks(tasks, cleared, threadId), [tasks, cleared, threadId]);
  const now = useNow(running.length > 0);
  const [folded, setFolded] = useState(false);
  if (running.length + finished.length === 0) return <div className={styles.empty}>{l10n.backgroundTasks.none}</div>;
  const rows = (list: ChatBackgroundWork[]) => list.map((t) => <TaskRow key={t.id} threadId={threadId} task={t} now={now} onStop={props.onStop} />);
  const Fold = folded ? ChevronRight : ChevronDown;
  return (
    <div className={styles.list} data-part="background-tasks">
      {running.length > 0 && <span className={styles.heading}>{l10n.backgroundTasks.running(running.length)}</span>}
      {rows(running)}
      {finished.length > 0 && (
        <div className={styles.fold}>
          <button type="button" className={styles.heading} aria-expanded={!folded} data-action="background-tasks-fold" onClick={() => setFolded(!folded)}>
            {l10n.backgroundTasks.finished(finished.length)}
            <Fold size={12} />
          </button>
          {threadId && (
            <IconButton title={l10n.backgroundTasks.clear} aria-label={l10n.backgroundTasks.clear} data-action="background-tasks-clear" onClick={() => clearTasks(threadId, finished)}>
              <Trash2 size={13} />
            </IconButton>
          )}
        </div>
      )}
      {!folded && rows(finished)}
    </div>
  );
}

const NONE: ChatBackgroundWork[] = [];

/** The open thread's Background tasks tab. */
export function BackgroundTasks() {
  const threadId = useStore((s) => s.threadId ?? undefined);
  const tasks = useStore((s) => (s.chat && s.chat.threadId === s.threadId ? s.chat.backgroundTasks : undefined));
  return <BackgroundTasksPanel threadId={threadId} tasks={tasks ?? NONE} onStop={threadId ? (id) => stopBackgroundWork(threadId, id) : undefined} />;
}
