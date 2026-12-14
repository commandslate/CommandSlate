// The card a turn leaves when it changed files: how many and how big, a chip
// per repo that opens that repo's diff, the changes in the diff window (a
// tab per repo it touched) and the turn alone in the dock. Its parts are laid out as Settings > Chat says
// (chat/_lib/turnCard.ts).
import { FileDiff, GitCompare, History, TriangleAlert } from "lucide-react";
import { useState, type ReactNode } from "react";

import { lineParts } from "../../lib/partLayout.ts";
import { leaf } from "../../lib/paths.ts";
import { l10n } from "../../l10n.ts";
import { pickTurn, showSurface, useStore } from "../../store.ts";
import { DiffDialog } from "../../source-control/_components/DiffDialog.tsx";
import type { Turn } from "../../turn-diffs/_lib/turns.ts";
import { ChangeCount } from "../../ui/ChangeCount.tsx";
import { useCardLayout, type CardItem, type CardLayout } from "../_lib/turnCard.ts";
import styles from "./TurnChanges.module.scss";

const CELLS = 5;

/** Five cells split green and red by how much was added against removed, as a size at a glance. */
function StatBar(props: { added: number; removed: number }) {
  const total = props.added + props.removed;
  const added = total ? Math.round((props.added / total) * CELLS) : 0;
  const removed = total ? Math.min(CELLS - added, Math.max(props.removed ? 1 : 0, Math.round((props.removed / total) * CELLS))) : 0;
  return (
    <span className={styles.bar} aria-hidden>
      {Array.from({ length: CELLS }, (_, i) => (
        <i key={i} data-cell={i < added ? "added" : i < added + removed ? "removed" : undefined} />
      ))}
    </span>
  );
}

/** The whole turn's split as one rule: green for what was added, red for what was removed. */
function SplitBar(props: { added: number; removed: number }) {
  return (
    <span className={styles.split} aria-hidden>
      {props.added > 0 && <i data-cell="added" style={{ flexGrow: props.added }} />}
      {props.removed > 0 && <i data-cell="removed" style={{ flexGrow: props.removed }} />}
    </span>
  );
}

export function TurnChanges(props: { turn: Turn }) {
  const { turn } = props;
  const checkouts = useStore((s) => s.checkouts);
  const layout = useCardLayout();
  const [showing, setShowing] = useState<string | null>(null);
  // The checkouts this turn touched, as the thread has them now.
  // A turn names a repo as spelt on disk and the thread keeps its folders lowercased, so they pair in any case.
  const named = (c: { folder: string }, name: string) => leaf(c.folder).toLowerCase() === name.toLowerCase();
  const touched = checkouts.filter((c) => !c.error && turn.repos.some((r) => named(c, r.name)));
  const shown = touched.find((c) => c.folder === showing);
  return (
    <>
      <TurnCard
        turn={turn}
        layout={layout}
        openable={turn.repos.filter((r) => touched.some((c) => named(c, r.name))).map((r) => r.name)}
        onOpen={(repo) => setShowing(touched.find((c) => named(c, repo))?.folder ?? null)}
        onViewTurn={() => {
          pickTurn(turn.id);
          showSurface("turns");
        }}
      />
      {shown && <DiffDialog checkout={shown} checkouts={touched} onClose={() => setShowing(null)} />}
    </>
  );
}

/**
 * The card itself, drawn from a turn and a layout alone, so Settings can
 * show it as it will look. [openable] names the repos still on the thread,
 * whose diffs [onOpen] opens.
 */
export function TurnCard(props: { turn: Turn; layout: CardLayout; openable: readonly string[]; onOpen?: (repo: string) => void; onViewTurn?: () => void }) {
  const { turn, layout, openable } = props;
  // A repo git could not read is said, not left out: its counts are 0.
  const read = turn.repos.filter((r) => !r.failed);
  const files = read.reduce((sum, r) => sum + r.files, 0);
  const added = read.reduce((sum, r) => sum + r.added, 0);
  const removed = read.reduce((sum, r) => sum + r.removed, 0);
  const open = turn.repos.filter((r) => !r.failed && openable.includes(r.name));

  /** One part, or nothing when it has nothing to say. */
  const part = (item: CardItem): ReactNode => {
    switch (item) {
      case "icon":
        return (
          <span key={item} className={styles.mark} data-card-part={item}>
            <GitCompare size={14} />
          </span>
        );
      case "summary":
        return (
          <span key={item} className={styles.title} data-card-part={item}>
            {read.length > 0 ? l10n.turnFilesChanged(files, read.length) : l10n.turnUnreadableIn(turn.repos.map((r) => r.name))}
          </span>
        );
      case "count":
        return (
          added + removed > 0 && (
            <span key={item} className={styles.total} data-card-part={item}>
              <ChangeCount added={added} removed={removed} />
            </span>
          )
        );
      case "bar":
        return added + removed > 0 && <SplitBar key={item} added={added} removed={removed} />;
      case "repos":
        return (
          <span key={item} className={styles.repos} data-card-part={item}>
            {turn.repos.map((r) => {
              if (r.failed) {
                return (
                  <span key={r.name} className={styles.chip} data-state="failed" title={l10n.turnLoadFailed(r.name)}>
                    <TriangleAlert size={12} />
                    {r.name}
                    <span className={styles.count}>{l10n.turnRepoUnreadable}</span>
                  </span>
                );
              }
              const body = (
                <>
                  <FileDiff size={12} />
                  {r.name}
                  <span className={styles.count}>{l10n.turnRepoFiles(r.files)}</span>
                  <StatBar added={r.added} removed={r.removed} />
                </>
              );
              // A repo no longer on the thread has no diff to open: its chip stays, as a fact.
              return openable.includes(r.name) ? (
                <button key={r.name} className={styles.chip} title={l10n.turnRepoOpenTip(r.name)} data-action="turn-open-diff" onClick={() => props.onOpen?.(r.name)}>
                  {body}
                </button>
              ) : (
                <span key={r.name} className={styles.chip} data-state="gone" title={l10n.turnRepoGoneTip(r.name)}>
                  {body}
                </span>
              );
            })}
          </span>
        );
      case "changes": {
        // One click, whatever the count: the diff window opens on the first repo, with a tab for each of the rest.
        const first = open[0];
        return (
          <button
            key={item}
            className={styles.action}
            data-kind="main"
            title={!first ? l10n.turnViewChangesGone : open.length > 1 ? l10n.turnViewChangesTip : l10n.turnRepoOpenTip(first.name)}
            disabled={!first}
            data-action="turn-view-changes"
            onClick={() => first && props.onOpen?.(first.name)}
          >
            <FileDiff size={13} />
            {l10n.turnViewChanges}
          </button>
        );
      }
      case "turn":
        return (
          <button key={item} className={styles.action} title={l10n.turnViewTurnTip} data-action="turn-view" onClick={props.onViewTurn}>
            <History size={13} />
            {l10n.turnViewTurn}
          </button>
        );
    }
  };

  return (
    <div className={styles.card} data-turn-changes={turn.id} data-density={layout.density}>
      {layout.lines.map((line, i) => {
        const start = line.start.map(part).filter(Boolean);
        const end = line.end.map(part).filter(Boolean);
        // A line whose parts all have nothing to say is left out.
        if (start.length + end.length === 0) return null;
        return (
          <div key={i} className={styles.line} data-main={lineParts(line).includes("summary") || undefined} data-card-line={i}>
            {start.length > 0 && <span className={styles.start}>{start}</span>}
            {end.length > 0 && <span className={styles.end}>{end}</span>}
          </div>
        );
      })}
    </div>
  );
}
