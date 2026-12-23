// One of the operator's own groups in a space's thread list (tgrp1), a
// "section" on screen, such as "Upcoming" or "Current": a quiet bar like the Bots fold with
// its name, how many threads it holds, the chevron, and folded, what of them
// works and what waits on the operator. Open, its rows under it. A thread
// dragged onto it moves into it (the whole fold lights); its bar is dragged to
// reorder the groups. A right-click on the bar offers New thread (made in the
// group), New section, Rename, Move up, Move down, Archive all threads and
// Delete section.
import { Archive, ArrowDown, ArrowUp, ChevronDown, ChevronRight, LayoutList, Pencil, SquarePen, Trash2 } from "lucide-react";
import { useContext, useState, type DragEvent, type ReactNode } from "react";

import type { ThreadGroup } from "../../../engine/wire.ts";
import { l10n } from "../../l10n.ts";
import { ContextMenu, MenuItem, MenuSeparator } from "../../ui/Menu.tsx";
import { NewSection } from "../newSection.ts";
import { DropZone } from "./DropZone.tsx";
import { GroupNameField } from "./GroupNameField.tsx";
import styles from "./GroupFold.module.scss";

/** What a group's bar takes to be dragged into another place among the groups, and other bars let go over it. */
export type GroupReorder = {
  onDragStart: (event: DragEvent<HTMLElement>) => void;
  onDragEnd: () => void;
  onDragOver: (event: DragEvent<HTMLElement>) => void;
  onDragLeave: (event: DragEvent<HTMLElement>) => void;
  onDrop: (event: DragEvent<HTMLElement>) => void;
  /** Where a group let go here would land: the line before or after this one. */
  drop?: "before" | "after";
};

export function GroupFold(props: {
  group: ThreadGroup;
  /** Its threads drawn here (top-level), its working and waiting ones counting their sub-threads. */
  count: number;
  working: number;
  waiting: number;
  open: boolean;
  onToggle: () => void;
  /** A thread that can be grouped is being dragged; [moves] when letting it go here would move it in. */
  threadDrag?: { active: boolean; moves: boolean; onDrop: (threadId: string) => void };
  reorder?: GroupReorder;
  /** Makes an empty thread in the group and opens it. */
  onNewThread: () => void;
  onRename: (name: string) => void;
  onDelete: () => void;
  /** Asks before archiving its threads; absent while it holds none. */
  onArchiveAll?: () => void;
  onMoveUp?: () => void;
  onMoveDown?: () => void;
  children: ReactNode;
}) {
  const { group } = props;
  const [menuAt, setMenuAt] = useState<{ x: number; y: number } | null>(null);
  const [renaming, setRenaming] = useState(false);
  const newSection = useContext(NewSection);
  const words = l10n.threadGroup;
  const drag = props.threadDrag;
  return (
    <DropZone zone="group" active={drag?.active ?? false} tint={drag?.moves} onDrop={(id) => drag?.onDrop(id)} className={styles.zone}>
      {(over) => (
        <div
          className={styles.group}
          data-thread-group={group.id}
          data-group-name={group.name}
          data-group-fold={props.open ? "open" : "folded"}
          data-drop={props.reorder?.drop}
          onDragOver={props.reorder?.onDragOver}
          onDragLeave={props.reorder?.onDragLeave}
          onDrop={props.reorder?.onDrop}
        >
          {renaming ? (
            <GroupNameField initial={group.name} onDone={(name) => (setRenaming(false), name !== null && name !== group.name && props.onRename(name))} />
          ) : (
            <button
              className={styles.bar}
              aria-expanded={props.open}
              aria-label={props.open ? words.fold(group.name) : words.unfold(group.name)}
              data-action="thread-group-fold"
              draggable={props.reorder !== undefined}
              onDragStart={props.reorder?.onDragStart}
              onDragEnd={props.reorder?.onDragEnd}
              onClick={props.onToggle}
              onDoubleClick={() => setRenaming(true)}
              onContextMenu={(e) => (e.preventDefault(), e.stopPropagation(), setMenuAt({ x: e.clientX, y: e.clientY }))}
            >
              <span className={styles.chevron}>{props.open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}</span>
              <span className={styles.name}>{over && drag?.moves ? words.dropHere(group.name) : group.name}</span>
              <span className={styles.count} title={words.count(props.count)} data-group-count={props.count}>
                {props.count}
              </span>
              {!props.open && props.working > 0 && (
                <span className={styles.working} title={words.working(props.working)} data-group-working={props.working}>
                  {props.working}
                </span>
              )}
              {!props.open && props.waiting > 0 && (
                <span className={styles.waiting} title={words.waiting(props.waiting)} data-group-waiting={props.waiting}>
                  {props.waiting}
                </span>
              )}
            </button>
          )}
          {menuAt && (
            <ContextMenu at={menuAt} onClose={() => setMenuAt(null)} data-panel="thread-group-menu">
              <MenuItem icon={<SquarePen size={14} />} data-action="thread-group-new-thread" onClick={() => (setMenuAt(null), props.onNewThread())}>
                {words.newThread}
              </MenuItem>
              {newSection && (
                <MenuItem icon={<LayoutList size={14} />} data-action="new-section" onClick={() => (setMenuAt(null), newSection())}>
                  {words.newSection}
                </MenuItem>
              )}
              <MenuSeparator />
              <MenuItem icon={<Pencil size={14} />} data-action="rename-thread-group" onClick={() => (setMenuAt(null), setRenaming(true))}>
                {words.rename}
              </MenuItem>
              <MenuItem icon={<ArrowUp size={14} />} data-action="move-thread-group-up" disabled={!props.onMoveUp} onClick={() => (setMenuAt(null), props.onMoveUp?.())}>
                {words.moveUp}
              </MenuItem>
              <MenuItem icon={<ArrowDown size={14} />} data-action="move-thread-group-down" disabled={!props.onMoveDown} onClick={() => (setMenuAt(null), props.onMoveDown?.())}>
                {words.moveDown}
              </MenuItem>
              <MenuSeparator />
              <MenuItem icon={<Archive size={14} />} data-action="archive-thread-group" disabled={!props.onArchiveAll} onClick={() => (setMenuAt(null), props.onArchiveAll?.())}>
                {words.archiveAll}
              </MenuItem>
              <MenuItem icon={<Trash2 size={14} />} danger data-action="delete-thread-group" onClick={() => (setMenuAt(null), props.onDelete())}>
                {words.delete}
              </MenuItem>
            </ContextMenu>
          )}
          {props.open && (props.count === 0 ? <div className={styles.empty}>{words.empty}</div> : props.children)}
        </div>
      )}
    </DropZone>
  );
}
