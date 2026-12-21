import { useState } from "react";

import { l10n } from "../../l10n.ts";
import { useStore } from "../../store.ts";
import { SubThreadRow, SubThreads } from "../SubThreadRow.tsx";
import { heldBy } from "../attemptsSay.ts";
import { mateShown, type MateThread } from "../spaceList.ts";
import styles from "./MateThreads.module.scss";

/** How many of a teammate's top-level threads show under it until its list is opened out. */
export const MATE_THREADS_SHOWN = 3;

/** The bots whose lists are opened out to every thread, kept as the sidebar keeps its folds. */
const MATES_EXPANDED = "cs.mateThreadsExpanded";

function keptExpanded(): Set<string> {
  try {
    const list: unknown = JSON.parse(localStorage.getItem(MATES_EXPANDED) ?? "[]");
    return new Set(Array.isArray(list) ? list.filter((id): id is string => typeof id === "string") : []);
  } catch {
    return new Set();
  }
}

/**
 * The open threads a teammate started, under its row: the first few, in
 * the list's order (on a turn, then needs you, then the rest), each with its
 * sub-threads nested under it at any depth and their roll-up, as the list
 * draws a coordinator's. Past the cap, or folded, one that waits on the
 * operator (or has a sub-thread that does) still shows. Then a line that
 * opens the list out in place to every one of them, and Show less to close it
 * again; which bots are opened out is kept across launches.
 */
export function MateThreads(props: { mateId: string; rows: MateThread[]; folded?: boolean; workspaceDir?: string }) {
  // Another space's bot ([workspaceDir]): its threads open that space first, and none of them is the one open.
  const { workspaceDir } = props;
  const onScreen = workspaceDir === undefined;
  const current = useStore((s) => (onScreen && s.view === "thread" ? s.threadId : null));
  const live = useStore((s) => s.threadRows);
  const [expanded, setExpanded] = useState(() => keptExpanded().has(props.mateId));
  const expand = (next: boolean) => {
    const kept = keptExpanded();
    if (next) kept.add(props.mateId);
    else kept.delete(props.mateId);
    localStorage.setItem(MATES_EXPANDED, JSON.stringify([...kept]));
    setExpanded(next);
  };
  const { shown, more } = mateShown(props.rows, expanded ? Infinity : MATE_THREADS_SHOWN, props.folded);
  // Opened out past the cap, a line closes it again; folded, the fold says what is hidden.
  const less = expanded && !props.folded && props.rows.length > MATE_THREADS_SHOWN;
  if (shown.length === 0 && more === 0) return null;
  return (
    <div className={styles.threads} data-mate-threads={props.mateId}>
      {shown.map(({ thread, subs, ...row }) => (
        <div key={thread.id} data-mate-thread={thread.id}>
          <SubThreadRow
            thread={thread}
            current={[thread, ...(row.asked ?? []).map((a) => a.thread)].some((t) => t.id === current)}
            live={live[thread.id]?.working ?? false}
            workspaceDir={workspaceDir}
            onScreen={onScreen}
            {...heldBy({ ...row, thread, subs })}
          />
          {subs.length > 0 && (
            <div className={styles.nested}>
              <SubThreads parent={thread.id} subs={subs} workspaceDir={workspaceDir} onScreen={onScreen} />
            </div>
          )}
        </div>
      ))}
      {more > 0 && (
        <button className={styles.more} aria-expanded={false} data-action="mate-threads-more" onClick={() => expand(true)}>
          {l10n.mateThreadsMore(more)}
        </button>
      )}
      {less && (
        <button className={styles.more} aria-expanded data-action="mate-threads-less" onClick={() => expand(false)}>
          {l10n.mateThreadsLess}
        </button>
      )}
    </div>
  );
}
