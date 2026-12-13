// A part of a space under a quiet bar that folds it away: the space's
// teammates (Bots) or its threads (Threads), how many, what of them waits on
// the operator (shown folded or not), and the chevron. Folded, only the bar
// is left. A right-click on the bar opens [menu], when there is one, and
// [add], when set, is a + left of the chevron while the bar is pointed at.
import { ChevronDown, ChevronRight, Plus } from "lucide-react";
import { useState, type ReactNode } from "react";

import { l10n } from "../../l10n.ts";
import { ContextMenu } from "../../ui/Menu.tsx";
import styles from "./TeamFold.module.scss";

/** What a fold holds: the bots' bar by default, or the threads'. */
type FoldOf = "team" | "threads";

const WORDS: Record<FoldOf, { name: string; waiting: (n: number) => string }> = {
  team: { name: l10n.teamFoldName, waiting: l10n.teamWaiting },
  threads: { name: l10n.threadsFoldName, waiting: l10n.threadsWaiting },
};

export function TeamFold(props: { of?: FoldOf; open: boolean; count: number; waiting: number; onToggle: () => void; menu?: ReactNode; add?: { title: string; run: () => void }; children: ReactNode }) {
  const of = props.of ?? "team";
  const words = WORDS[of];
  const [menuAt, setMenuAt] = useState<{ x: number; y: number } | null>(null);
  return (
    <div className={styles.team} data-team-fold={of === "team" ? (props.open ? "open" : "folded") : undefined} data-threads-fold={of === "threads" ? (props.open ? "open" : "folded") : undefined}>
      <div className={styles.barRow}>
        <button
          className={styles.bar}
          aria-expanded={props.open}
          data-action={of === "team" ? "team-fold" : "threads-fold"}
          onClick={props.onToggle}
          onContextMenu={props.menu ? (e) => (e.preventDefault(), setMenuAt({ x: e.clientX, y: e.clientY })) : undefined}
        >
          <span className={styles.name}>{words.name}</span>
          <span className={styles.count}>{props.count}</span>
          {props.waiting > 0 && (
            <span className={styles.waiting} title={words.waiting(props.waiting)} data-team-waiting={props.waiting}>
              {props.waiting}
            </span>
          )}
          <span className={styles.chevron}>{props.open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}</span>
        </button>
        {/* Beside the bar, not in it: a button holds no other button. */}
        {props.add && (
          <button className={styles.add} title={props.add.title} aria-label={props.add.title} data-action={`${of}-fold-add`} onClick={props.add.run}>
            <Plus size={14} />
          </button>
        )}
      </div>
      {menuAt && props.menu && (
        <ContextMenu at={menuAt} onClose={() => setMenuAt(null)} data-panel={`${of}-fold-menu`}>
          {props.menu}
        </ContextMenu>
      )}
      {props.open && props.children}
    </div>
  );
}
