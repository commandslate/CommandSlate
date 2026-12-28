// The Archive: its own fold at the thread list's foot, apart from the spaces.
// Its bar counts the archived threads and opens them in a scroll of their own:
// a search on top, then the threads grouped by when they were archived (Today,
// Yesterday, This week, This month, Older), newest first, each group under its
// label. An archived parent has
// its sub-threads nested under it, at any depth; a sub-thread archived alone
// stays under its open parent in the list instead. Rows are the list's own
// thread rows, Restore and Close in their right-click menu; a page shows at a time. Close all sits on the
// bar, and the seam over it sets how tall it may be. A thread dragged onto the bar is archived. The bar is always drawn, so
// the Archive is found where it was; empty, it counts 0 and does not open.
import { Archive, ChevronDown, Search, Trash2, X } from "lucide-react";
import { Fragment, useDeferredValue, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";

import type { ThreadRecord } from "../../../engine/wire.ts";
import { l10n } from "../../l10n.ts";
import { resizeArchive, toggleArchived, useStore } from "../../store.ts";
import { rollupOf, type SubNode } from "../spaceList.ts";
import { SubThreads } from "../SubThreadRow.tsx";
import { ThreadRow } from "../ThreadRow.tsx";
import { Button } from "../../ui/Button.tsx";
import { Count } from "../../ui/Count.tsx";
import { IconButton } from "../../ui/IconButton.tsx";
import { SplitSeam } from "../../ui/Splitter.tsx";
import { Spacer } from "../../ui/Text.tsx";
import { archiveGroups } from "../archiveGroups.ts";
import { DropZone } from "./DropZone.tsx";
import styles from "./ArchiveFold.module.scss";

/** How many archived threads show before "Show more", and how many each press adds. */
const PAGE = 30;

/** The search shows once there are more archived threads than fit at a glance. */
const SEARCH_FROM = 6;

const NONE: ReadonlyMap<string, ThreadRecord[]> = new Map();

export function ArchiveFold(props: {
  threads: ThreadRecord[];
  /** Each thread's sub-threads (nestThreads), nested under its row at any depth and counted on it. */
  subThreads?: ReadonlyMap<string, ThreadRecord[]>;
  /** A thread that is not archived is being dragged. */
  dragging: boolean;
  onDrop: (threadId: string) => void;
  /** Asks to close every archived thread. */
  onCloseAll: () => void;
  /** A row of it is dragged (its id) or let go (null), as the list's rows say. */
  onDrag: (threadId: string | null) => void;
}) {
  const open = useStore((s) => s.showArchived);
  const height = useStore((s) => s.archiveHeight);
  const section = useRef<HTMLElement>(null);
  /** The height on screen as a drag of the seam starts, which may be less than the height it may take. */
  const pressed = useRef(0);
  const [limit, setLimit] = useState(PAGE);
  const [query, setQuery] = useState("");
  const typed = useDeferredValue(query);
  const { threads } = props;
  const subThreads = props.subThreads ?? NONE;
  const groups = useMemo(() => archiveGroups(threads, typed, new Date(), subThreads), [threads, typed, subThreads]);
  const current = useStore((s) => (s.view === "thread" ? s.threadId : null));
  // An archived thread's sub-threads, at any depth, as the list nests them; none is live or waiting once archived.
  const nodes = (id: string): SubNode[] => (subThreads.get(id) ?? []).map((t) => ({ thread: t, state: "recent", subs: nodes(t.id) }));
  // An archived thread's row, the list's own, then its sub-threads under it as the list draws them.
  const tree = (t: ThreadRecord): ReactNode => {
    const subs = nodes(t.id);
    const rollup = subs.length > 0 ? rollupOf(subs) : undefined;
    return (
      <Fragment key={t.id}>
        <ThreadRow thread={t} current={current === t.id} live={false} onDrag={props.onDrag} groupSize={rollup?.total} groupWorking={0} groupNeedsYou={0} />
        <SubThreads parent={t.id} subs={subs} />
      </Fragment>
    );
  };
  const shown = open && threads.length > 0 && !props.dragging;
  const found = groups.reduce((n, g) => n + g.threads.length, 0);
  // Pages count rows across the groups, so a group can end mid-way with Show more under it.
  let left = limit;
  const paged = groups.flatMap((g) => {
    const rows = g.threads.slice(0, Math.max(0, left));
    left -= rows.length;
    return rows.length > 0 ? [{ ...g, threads: rows }] : [];
  });
  const more = found - limit;
  return (
    <DropZone zone="archive" active={props.dragging} onDrop={props.onDrop} className={styles.archive} style={height === null ? undefined : ({ "--archive-height": `${height}px` } as CSSProperties)} tint>
      {shown && (
        <SplitSeam
          grip
          axis="y"
          label={l10n.resizeArchive}
          onStart={() => (pressed.current = section.current?.parentElement?.offsetHeight ?? 0)}
          onDrag={(moved) => resizeArchive(pressed.current - moved)}
          onEnd={() => {}}
          onReset={() => resizeArchive(null)}
        />
      )}
      <section ref={section} data-archive data-open={shown || undefined}>
        <div className={styles.head}>
          <button className={styles.bar} aria-expanded={shown} data-action="archive" onClick={toggleArchived}>
            <Archive size={14} />
            <span className={styles.name}>{props.dragging ? l10n.threadDropToArchive : l10n.archiveRow}</span>
            {!props.dragging && <Count value={threads.length} />}
            <Spacer />
            {!props.dragging && <ChevronDown className={styles.chevron} size={14} />}
          </button>
          {!props.dragging && threads.length > 0 && (
            <IconButton className={styles.closeAll} title={l10n.threadListCloseAll(threads.length, l10n.archiveRow)} data-action="close-archive" onClick={props.onCloseAll}>
              <Trash2 size={13} />
            </IconButton>
          )}
        </div>
        {shown && (
          <div className={styles.body}>
            {threads.length >= SEARCH_FROM && (
              <label className={styles.search}>
                <Search size={13} />
                <input
                  type="search"
                  value={query}
                  placeholder={l10n.archiveFold.search}
                  aria-label={l10n.archiveFold.search}
                  data-field="archive-search"
                  onChange={(e) => (setQuery(e.target.value), setLimit(PAGE))}
                  onKeyDown={(e) => e.key === "Escape" && query && (e.stopPropagation(), setQuery(""))}
                />
                {query && (
                  <IconButton title={l10n.cancel} data-action="clear-archive-search" onClick={() => setQuery("")}>
                    <X size={12} />
                  </IconButton>
                )}
              </label>
            )}
            <div className={styles.list} data-list="archive">
              {paged.map((g) => (
                <section key={g.when} data-when={g.when}>
                  <h3 className={styles.when}>
                    {l10n.archiveFold.when[g.when]}
                    <span className={styles.whenCount}>{groups.find((all) => all.when === g.when)?.threads.length}</span>
                  </h3>
                  {g.threads.map((t) => tree(t))}
                </section>
              ))}
              {found === 0 && <p className={styles.none}>{l10n.archiveFold.noMatch(typed)}</p>}
              {more > 0 && (
                <Button variant="quiet" data-action="archive-more" onClick={() => setLimit(limit + PAGE)}>
                  {l10n.threadArchiveShowMore(Math.min(more, PAGE))}
                </Button>
              )}
            </div>
          </div>
        )}
      </section>
    </DropZone>
  );
}
