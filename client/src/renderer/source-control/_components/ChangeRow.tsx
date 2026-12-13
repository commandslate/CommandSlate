import { ChevronDown, ChevronRight, Minus, Plus, Undo2 } from "lucide-react";
import { useState } from "react";

import { l10n } from "../../l10n.ts";
import { pathItems } from "../../open-in/pathItems.tsx";
import { getState, hostFileAt, openFile, useStore } from "../../store.ts";
import { cx } from "../../ui/cx.ts";
import { IconButton } from "../../ui/IconButton.tsx";
import { ContextMenu, MenuItem, MenuSeparator } from "../../ui/Menu.tsx";
import type { Change } from "../gitStatus.ts";
import styles from "./ChangeRow.module.scss";
import { DiffView } from "./DiffView.tsx";

/** How a change's letter is coloured; any other reads as modified. */
const STATUS_CLASS: Record<string, string | undefined> = { A: styles.added, U: styles.added, D: styles.deleted, "!": styles.conflicted };

/**
 * One changed file: a click unfolds its diff, and its actions (stage or
 * unstage, discard) show at the far right while the row is pointed at. A
 * right click offers them too, with opening the file and copying its path.
 */
export function ChangeRow(props: {
  dir: string;
  /** The checkout as the Explorer names it (its folder's name), for Open File. */
  repo: string;
  change: Change;
  open: boolean;
  onToggle: () => void;
  onStage: () => void;
  onUnstage: () => void;
  onDiscard: () => void;
}) {
  const { change } = props;
  const cut = change.path.lastIndexOf("/") + 1;
  const [menuAt, setMenuAt] = useState<{ x: number; y: number } | null>(null);
  const apps = useStore((s) => s.openInApps);
  const platform = useStore((s) => s.machine?.platform);
  // A remote thread's file is copied here to open, reveal or save.
  const onHost = useStore((s) => hostFileAt(s, props.repo, change.path) !== null);
  const gone = change.status === "D";
  return (
    <div data-change={change.path} data-staged={change.staged}>
      <div className={styles.row} onContextMenu={(e) => (e.preventDefault(), setMenuAt({ x: e.clientX, y: e.clientY }))}>
        <button className={styles.file} aria-expanded={props.open} onClick={props.onToggle}>
          {props.open ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
          <span className={styles.path}>
            <b>{change.path.slice(cut)}</b>
            <span className={styles.dir}>{change.path.slice(0, cut).replace(/\/$/, "")}</span>
          </span>
        </button>
        <span className={styles.actions}>
          {change.staged ? (
            <IconButton title={l10n.scUnstage} data-action="unstage" onClick={props.onUnstage}>
              <Minus size={14} />
            </IconButton>
          ) : (
            <>
              <IconButton title={l10n.scDiscard} data-action="discard" onClick={props.onDiscard}>
                <Undo2 size={14} />
              </IconButton>
              <IconButton title={l10n.scStage} data-action="stage" onClick={props.onStage}>
                <Plus size={14} />
              </IconButton>
            </>
          )}
        </span>
        <span className={cx(styles.status, STATUS_CLASS[change.status] ?? styles.modified)} title={change.conflicted ? l10n.scConflicted : undefined}>
          {change.status}
        </span>
      </div>
      {props.open && <DiffView dir={props.dir} change={change} />}
      {menuAt && (
        <ContextMenu at={menuAt} onClose={() => setMenuAt(null)} data-panel="change-menu">
          {!gone && (
            <MenuItem data-action="open-file" onClick={() => openFile(props.repo, change.path)}>
              {l10n.changeMenu.openFile}
            </MenuItem>
          )}
          <MenuItem data-action="toggle-diff" onClick={props.onToggle}>
            {props.open ? l10n.changeMenu.hideDiff : l10n.changeMenu.showDiff}
          </MenuItem>
          <MenuSeparator />
          {change.staged ? (
            <MenuItem data-action="unstage" onClick={props.onUnstage}>
              {l10n.changeMenu.unstage}
            </MenuItem>
          ) : (
            <>
              <MenuItem data-action="stage" onClick={props.onStage}>
                {l10n.changeMenu.stage}
              </MenuItem>
              <MenuItem data-action="discard" onClick={props.onDiscard}>
                {l10n.changeMenu.discard}
              </MenuItem>
            </>
          )}
          <MenuSeparator />
          {pathItems({ abs: gone ? null : `${props.dir}/${change.path}`, relative: change.path, dir: false, apps, platform, host: onHost && !gone ? hostFileAt(getState(), props.repo, change.path) : null })}
        </ContextMenu>
      )}
    </div>
  );
}
