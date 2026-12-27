// A thread row's right-click menu: where it sits in the list (pinned, archived, snoozed, tidied away), its name, its
// changes, merging a fork back, its agent and build output, how the rows are
// laid out, and closing it.
import { Archive, ArchiveRestore, BrushCleaning, CirclePause, CornerUpLeft, ExternalLink, FileDiff, GitFork, GitMerge, LayoutList, Network, Pencil, Pin, PinOff, Trash2, Undo2 } from "lucide-react";

import type { ThreadRecord } from "../../../engine/wire.ts";
import { l10n } from "../../l10n.ts";
import { useContext, useEffect, useState } from "react";

import {
  archiveThread,
  CAPABILITIES,
  canMakeCoordinator,
  capsOf,
  clearsBuildOutput,
  clearThreadBuildOutput,
  closeThreadSession,
  makeCoordinator,
  mergeBaseIntoThread,
  pinThread,
  popOutThread,
  putBackThread,
  showSettings,
  threadAwake,
  threadHasSession,
  useStore,
  viewThreadChanges,
} from "../../store.ts";
import { MoveItems } from "../../thread/_components/MoveItems.tsx";
import { NewSection } from "../newSection.ts";
import { ShelfItems } from "./ShelfItems.tsx";
import { MoveToProject } from "./MoveToProject.tsx";
import { ContextMenu, MenuItem, MenuSeparator } from "../../ui/Menu.tsx";
import { threadTarget, usePluginMenuItems } from "../../plugins/_components/PluginMenuItems.tsx";

const ICON = 14;
/** How long the menu waits for the thread's runs before it opens without them, in ms. */
const RUNS_WAIT = 300;

export function ThreadMenu(props: {
  thread: ThreadRecord;
  live: boolean;
  /** The space the thread is in; the one on screen unless given. */
  workspaceDir?: string;
  /** False for a row in a space not on screen: what needs its space open (changes, merges) is left out. */
  onScreen?: boolean;
  at: { x: number; y: number };
  /** Absent where the thread's name is not what is shown, as on an attempt's tab. */
  onRename?: () => void;
  onDelete: () => void;
  onMergeBranch: () => void;
  /** Given by a row whose thread can be a fork; the item shows only on one. */
  onMergeBack?: () => void;
  onClose: () => void;
}) {
  const { thread, workspaceDir } = props;
  const onScreen = props.onScreen ?? true;
  const newSection = useContext(NewSection);
  // Each item asks the engine the thread runs on: a remote thread's host, which may be older or newer than this one.
  const canMergeBack = useStore((s) => capsOf(s, thread.id).includes("side1")) && !!thread.forkedFrom && !!props.onMergeBack;
  const canPin = useStore((s) => capsOf(s, thread.id).includes("thr2"));
  const canMergeBranch = useStore((s) => capsOf(s, thread.id).includes("tmrg2"));
  // Only the operator converts a thread, from here: a top-level one, never a sub-thread (mkco1).
  const canCoordinate = useStore((s) => canMakeCoordinator(thread, capsOf(s, thread.id)));
  const work = useStore((s) => s.threadWork[thread.id]);
  const popped = useStore((s) => s.popped.includes(thread.id));
  const archived = Boolean(thread.archivedAt);
  const folders = thread.folders ?? [];
  const quietly = (work: Promise<unknown>) => void work.catch(() => undefined);
  const awake = useStore((s) => props.live || threadAwake(s, thread.id));
  // Its agent's runs are asked for before the menu shows: a native menu (macOS) is built once as it opens, so
  // Close session must be right from the start. An engine slow to answer is not waited on past RUNS_WAIT;
  // then an agent up is enough to offer it.
  const [running, setRunning] = useState<boolean | null>(null);
  useEffect(() => {
    let live = true;
    const late = setTimeout(() => live && setRunning((has) => has ?? false), RUNS_WAIT);
    void threadHasSession(thread.id, workspaceDir)
      .catch(() => false)
      .then((has) => live && setRunning((was) => was ?? has));
    return () => {
      live = false;
      clearTimeout(late);
    };
  }, [thread.id, workspaceDir]);
  const canClear = useStore(clearsBuildOutput);
  const worktrees = thread.worktrees?.length ?? 0;
  const pluginItems = usePluginMenuItems("thread", threadTarget(thread));
  if (running === null) return null;
  return (
    <ContextMenu at={props.at} onClose={props.onClose} data-panel="thread-menu">
      {/* A browser tab has no windows of its own to pop a thread into. */}
      {CAPABILITIES.windows && (
        <MenuItem
          icon={popped ? <Undo2 size={ICON} /> : <ExternalLink size={ICON} />}
          data-action={popped ? "put-back" : "pop-out"}
          shortcut="p"
          onClick={() => (popped ? putBackThread(thread.id) : popOutThread(thread.id, workspaceDir))}
        >
          {popped ? l10n.threadPutBack : l10n.threadPopOut}
        </MenuItem>
      )}
      {canPin && (
        <MenuItem icon={thread.pinned ? <PinOff size={ICON} /> : <Pin size={ICON} />} data-action="pin-thread" shortcut="q" onClick={() => quietly(pinThread(thread.id, !thread.pinned, workspaceDir))}>
          {thread.pinned ? l10n.threadUnpin : l10n.threadPin}
        </MenuItem>
      )}
      <MenuItem
        icon={archived ? <ArchiveRestore size={ICON} /> : <Archive size={ICON} />}
        data-action="archive-thread"
        shortcut="a"
        onClick={() => quietly(archiveThread(thread.id, !archived, workspaceDir))}
      >
        {archived ? l10n.unarchive : l10n.archive}
      </MenuItem>
      <ShelfItems thread={thread} workspaceDir={workspaceDir} />
      {props.onRename && (
        <MenuItem icon={<Pencil size={ICON} />} data-action="rename-thread" shortcut="r" onClick={props.onRename}>
          {l10n.threadRenameTitle}
        </MenuItem>
      )}
      {canCoordinate && (
        <MenuItem
          icon={<Network size={ICON} />}
          data-action="make-coordinator"
          hint={l10n.threadMakeCoordinatorHint}
          onClick={() => quietly(makeCoordinator(thread.id, thread.title ?? l10n.threadMakeCoordinatorUntitled, workspaceDir))}
        >
          {l10n.threadMakeCoordinator}
        </MenuItem>
      )}
      {onScreen && folders.length > 0 && (
        <MenuItem icon={<FileDiff size={ICON} />} data-action="view-changes" shortcut="v" onClick={() => viewThreadChanges(thread.id)}>
          {l10n.threadViewChanges}
        </MenuItem>
      )}
      {onScreen && work?.base && (
        <MenuItem icon={<GitMerge size={ICON} />} data-action="merge-base" disabled={work.behindBase === 0} onClick={() => void mergeBaseIntoThread(thread.id)}>
          {l10n.threadMergeBaseInto(work.base)}
        </MenuItem>
      )}
      {onScreen && canMergeBranch && (thread.worktrees?.length ?? 0) > 0 && (
        <MenuItem icon={<GitFork size={ICON} />} data-action="merge-branch" onClick={props.onMergeBranch}>
          {l10n.threadMergeBranchInto}
        </MenuItem>
      )}
      {onScreen && canMergeBack && (
        <MenuItem icon={<CornerUpLeft size={ICON} />} data-action="merge-back-fork" onClick={() => props.onMergeBack?.()}>
          {l10n.fork.mergeBack}
        </MenuItem>
      )}
      {/* To another project, or out of one into Threads (home1). */}
      <MoveToProject thread={thread} workspaceDir={workspaceDir} />
      {/* To another computer (tmove1): its own separator, and nothing for a thread that cannot move. */}
      {onScreen && <MoveItems thread={thread} />}
      <MenuSeparator />
      <MenuItem
        icon={<CirclePause size={ICON} />}
        data-action="close-session"
        shortcut="c"
        disabled={!awake && !running}
        hint={l10n.threadCloseSessionHint}
        onClick={() => quietly(closeThreadSession(thread.id, workspaceDir))}
      >
        {l10n.threadCloseSession}
      </MenuItem>
      {canClear && (
        <MenuItem
          icon={<BrushCleaning size={ICON} />}
          data-action="clear-build-output"
          disabled={worktrees === 0}
          hint={worktrees === 0 ? l10n.threadClearBuildNoWorktrees : l10n.threadClearBuildHint(worktrees)}
          onClick={() => quietly(clearThreadBuildOutput(thread, workspaceDir))}
        >
          {l10n.threadClearBuild}
        </MenuItem>
      )}
      <MenuSeparator />
      {newSection && (
        <MenuItem icon={<LayoutList size={ICON} />} data-action="new-section" onClick={newSection}>
          {l10n.threadGroup.newSection}
        </MenuItem>
      )}
      {/* How every row is laid out, not this thread's alone: Settings > Sidebar > Thread rows. */}
      <MenuItem icon={<LayoutList size={ICON} />} data-action="edit-row-layout" onClick={() => showSettings(true, "sidebar#threadRows")}>
        {l10n.threadEditRowLayout}
      </MenuItem>
      {canPin && (
        <>
          <MenuSeparator />
          <MenuItem danger icon={<Trash2 size={ICON} />} data-action="delete-thread" onClick={props.onDelete}>
            {l10n.threadDelete}
          </MenuItem>
        </>
      )}
      {pluginItems}
    </ContextMenu>
  );
}
