import { AlarmClock, ArrowRightLeft, BrushCleaning, Laptop, Split } from "lucide-react";
import { memo, useMemo, useState } from "react";

import type { ThreadRecord } from "../../engine/wire.ts";
import { requestRef } from "../ci/ci.ts";
import { l10n } from "../l10n.ts";
import { modelName, providerName } from "../providers/providers.ts";
import { environmentOfThread, getState, isPuttingToSleep, openSpaceThread, providerById, renameThread, selectThread, sendKey, threadById, useStore, workspaceByDir, type Workspace } from "../store.ts";
import { anyWaking, notSent } from "../chat/_lib/pendingSends.ts";
import { cx } from "../ui/cx.ts";
import { Field } from "../ui/Field.tsx";
import { HoverCard } from "../ui/HoverCard.tsx";
import { CloseThreadDialog } from "./_components/CloseThreadDialog.tsx";
import { MergeBackDialog } from "./_components/MergeBackDialog.tsx";
import { MergeBranchDialog } from "./_components/MergeBranchDialog.tsx";
import { THREAD_DRAG } from "./_components/DropZone.tsx";
import { dragTag, THREAD_MOVE, type MoveDrag } from "./_components/MoveDrop.tsx";
import { indented, RowLines, type RowFacts } from "./_components/RowLines.tsx";
import { ThreadCard } from "./_components/ThreadCard.tsx";
import { ThreadMenu } from "./_components/ThreadMenu.tsx";
import { WorkspaceTile } from "../workspaces/_components/WorkspaceTile.tsx";
import { useDragOut } from "./useDragOut.ts";
import { TicketChips, useThreadBadges } from "../plugins/_components/ThreadBadges.tsx";
import { PluginRowActions } from "../plugins/_components/PluginMenuItems.tsx";
import type { AttemptsTone } from "./attemptsSay.ts";
import { markClick, useMarked } from "./marks.ts";
import { useRowFill } from "./rowFill.ts";
import { archivedRowLayout, presetLayout, useRowLayout } from "./rowLayout.ts";
import { overlapMark, overlapSays, rowSays, rowTone, rowWord, setupState, type RowWake } from "./rowStatus.ts";
import { branchLine, isNewThread, repoLine } from "./threadGroups.ts";
import styles from "./ThreadRow.module.scss";

/**
 * A thread in the list, laid out as Settings > Sidebar says (rowLayout.ts); unless changed, one line:
 * its provider's mark, its title, a moon while it sleeps, its CI dot and
 * its diff, then what it says of itself (RowEnd). A coloured edge says what needs the operator, or work
 * ready or merged. A fork names the thread it came from on a line under
 * its lines. A new thread (isNewThread) is always one line, whatever it
 * says beside its title, and an archived one has the Archive's own lines
 * (archivedRowLayout). What the mods put on it is the Ticket part. What the
 * edge means and its repos are on the hover card, with the rest, and in the
 * row's spoken name. A busy row shimmers its title; one that needs the
 * operator has a wider edge and a filled dot at its end, the loudest signal.
 * A double click renames it in place, a right click opens its menu, and it
 * drags onto its space's head to pin, the Archive, or back into the list. In
 * the Needs you strip it may be another space's ([workspaceDir], not
 * [onScreen]): it names that space ([tag]), opens it first, and its menu acts
 * there; only the space on screen's rows drop in the list. Memoised: the list
 * redraws on every poll that moves any thread, and a row draws only when its
 * own thread does.
 */
export const ThreadRow = memo(function ThreadRow(props: {
  thread: ThreadRecord;
  current: boolean;
  live: boolean;
  onDrag: (threadId: string | null) => void;
  /** Any row, on screen or not, dragged to move it to another space (home1). */
  onMoveDrag?: (drag: MoveDrag | null) => void;
  /** The space the thread is in; the one on screen unless given. */
  workspaceDir?: string;
  /** False for another space's thread, as the Needs you strip shows one. */
  onScreen?: boolean;
  /** The space named under the row, in the Needs you strip. */
  tag?: Workspace;
  /** On a shelf (shelf1), when it comes back or why it was moved there, and the longer words for a pointer. */
  shelfSays?: string;
  shelfTitle?: string;
  /** A coordinator's sub-threads: how many, and how many work and wait on the operator. */
  groupSize?: number;
  groupWorking?: number;
  groupNeedsYou?: number;
  /** Where the attempts asked for in it stand (try1), and how loud that is. */
  attemptsSay?: string;
  attemptsTone?: AttemptsTone;
}) {
  const { thread, workspaceDir } = props;
  const onScreen = props.onScreen ?? true;
  const [renaming, setRenaming] = useState(false);
  const [menuAt, setMenuAt] = useState<{ x: number; y: number } | null>(null);
  const [closing, setClosing] = useState(false);
  const [merging, setMerging] = useState(false);
  const [mergingBack, setMergingBack] = useState(false);
  // A fork names the thread it came from, by that thread's title now while it is still there.
  const forkOf = useStore((s) => (thread.forkedFrom ? threadById(s.threads, thread.forkedFrom.threadId)?.title || thread.forkedFrom.title : undefined));
  /** While this row is dragged: stops watching and says whether the drag left the window. */
  const dragOut = useDragOut({ thread: thread.id, workspaceDir });
  const [title, setTitle] = useState(thread.title ?? "");
  const marked = useMarked(thread.id);
  const work = useStore((s) => s.threadWork[thread.id]);
  const listed = useStore((s) => s.threadRows[thread.id]);
  // The two things it is made from are the store's own, so the pick answers the same until one changes;
  // the host's name and state are worked out from them here, never as a new object from the pick.
  const hostedOn = useStore((s) => s.remoteThreadHosts[thread.id]);
  const environments = useStore((s) => s.environments);
  const remoteHost = useMemo(
    () => (hostedOn ? environmentOfThread({ remoteThreadHosts: { [thread.id]: hostedOn }, environments }, thread.id) : null),
    [hostedOn, environments, thread.id],
  );
  // A move to another computer (tmove1): this window's under way, else one left marked on the record.
  const move = useStore((s) => s.threadMoves[thread.id]);
  const movingTo = move?.project ? move.project : move ? (move.to === "local" ? l10n.environments.thisComputer : (environments.find((e) => e.id === move.to)?.name ?? l10n.environments.remoteHost)) : (thread.moving?.to ?? null);
  const puttingToSleep = useStore((s) => isPuttingToSleep(s, thread.id));
  // Only a send's wake shows here: opening a chat wakes it ahead quietly.
  const wake = useStore((s): RowWake | undefined => {
    const pending = s.pending[sendKey("thread", thread.id)];
    return notSent(pending) ? "notSent" : anyWaking(pending) ? "waking" : undefined;
  });
  // Until the engine lists it, a thread's line is the time it has worked; so it is when the word is about its base.
  // While it watches (watch1), the line says what, so a watch reads apart from a turn.
  const status = useMemo(() => rowWord(listed?.status, thread.workedMs, listed?.watching), [listed, thread.workedMs]);
  // One folder is every row's repo, so naming it says nothing.
  const manyFolders = useStore((s) => (workspaceByDir(s.workspaces, s.workspaceDir)?.folders.length ?? 0) > 1);
  const chosen = useRowLayout();
  // Until a branch is cut there is little to say, so it takes one line whatever the settings' layout.
  const isNew = isNewThread(thread);
  const layout = isNew ? presetLayout("oneLine", chosen.density) : thread.archivedAt ? archivedRowLayout(chosen) : chosen;
  // What the mods put on it, drawn by the layout's Ticket part.
  const badges = useThreadBadges(thread.id);
  const fill = useRowFill();
  // What its chat runs on, by the model's own name; the provider's until the engine lists it.
  const model = useStore((s) => {
    const tuned = s.threadRows[thread.id]?.model;
    return tuned ? modelName(providerById(s.providers, tuned.provider), tuned.model) || providerName(s.providers, tuned.provider) : providerName(s.providers, thread.provider);
  });
  const commit = () => {
    setRenaming(false);
    if (title.trim() && title !== thread.title) void renameThread(thread.id, title.trim(), workspaceDir).catch(() => setTitle(thread.title ?? ""));
  };
  if (renaming) {
    return (
      <div className={styles.row}>
        <Field
          autoFocus
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === "Enter") commit();
            if (e.key === "Escape") {
              setTitle(thread.title ?? "");
              setRenaming(false);
            }
          }}
        />
      </div>
    );
  }
  const repos = repoLine(thread);
  const waiting = !!thread.needsYou || !!listed?.waitingOnYou;
  const busy = props.live && !waiting;
  // Waiting on the operator wins the edge, whatever the status line says.
  const tone = waiting ? "needsYou" : rowTone(status, wake);
  // Its tuning's provider once the engine lists it, else the one it was made with.
  const provider = listed?.model?.provider ?? thread.provider;
  // What the edge means, for the row's spoken name; the repo with it where the workspace has several.
  const overlap = thread.archivedAt ? undefined : overlapMark(work);
  const said = [repos && manyFolders ? repos : undefined, rowSays(status), overlap && overlapSays(overlap)].filter(Boolean).join(", ");
  const request = listed?.ci?.mergeRequests[0];
  const facts: RowFacts = {
    title: thread.title || l10n.untitled,
    untitled: !thread.title,
    provider,
    attempts: props.attemptsSay && props.attemptsTone ? { says: props.attemptsSay, tone: props.attemptsTone } : undefined,
    busy,
    needsYou: tone === "needsYou" && wake !== "notSent",
    status,
    work,
    wake,
    asleep: listed?.asleep,
    leftUp: listed?.leftUp,
    isPuttingToSleep: puttingToSleep,
    workedMs: thread.workedMs,
    setup: setupState(thread),
    ci: listed?.ci?.state,
    repo: repos,
    branch: branchLine(thread),
    request: request && { ref: requestRef(request), merged: request.merged },
    tickets: badges.length > 0 ? <TicketChips badges={badges} /> : undefined,
    model,
    lastActiveAt: thread.lastActiveAt,
    archivedAt: thread.archivedAt,
    pinned: !!thread.pinned && !thread.archivedAt,
    overlap,
    // Its marker opens the thread it meets, in the space that row is in.
    onOverlap: (other) => (onScreen ? selectThread(other) : workspaceDir && openSpaceThread(workspaceDir, other)),
  };
  return (
    <>
    <HoverCard card={() => <ThreadCard thread={thread} live={props.live} workspaceDir={workspaceDir} onScreen={onScreen} />} disabled={menuAt !== null}>
      <div
        className={styles.row}
        role="button"
        tabIndex={0}
        aria-current={props.current}
        aria-selected={marked || undefined}
        data-thread={thread.id}
        data-tone={tone}
        data-density={layout.density}
        data-fill={fill}
        data-new={isNew || undefined}
        data-offline={remoteHost?.offline ? "true" : undefined}
        draggable
        onDragStart={(e) => {
          // Only the space on screen's rows drop onto its head, its Archive or back into its list.
          if (onScreen) e.dataTransfer.setData(THREAD_DRAG, thread.id);
          e.dataTransfer.effectAllowed = "move";
          dragOut.start(e);
          if (onScreen) props.onDrag(thread.id);
          // Any row moves onto another space's head: its space goes with it, as the drag's type alone says it is one.
          const from = workspaceDir ?? getState().workspaceDir;
          if (props.onMoveDrag && from) {
            e.dataTransfer.setData(THREAD_MOVE, thread.id);
            dragTag(e, thread.title || l10n.untitled);
            props.onMoveDrag({ threadId: thread.id, workspaceDir: from });
          }
        }}
        onDragEnd={(e) => {
          props.onDrag(null);
          props.onMoveDrag?.(null);
          // Let go outside the window, with nothing taking it, the thread pops out into a window of its own, under the pointer.
          dragOut.end(e);
        }}
        onContextMenu={(e) => (e.preventDefault(), setMenuAt({ x: e.clientX, y: e.clientY }))}
        onClick={(e) => (onScreen ? markClick(e, thread.id, getState().threadId) || selectThread(thread.id) : workspaceDir && openSpaceThread(workspaceDir, thread.id))}
        onKeyDown={(e) => e.key === "Enter" && (onScreen ? selectThread(thread.id) : workspaceDir && openSpaceThread(workspaceDir, thread.id))}
        onDoubleClick={(e) => !(e.shiftKey || e.metaKey || e.ctrlKey) && setRenaming(true)}
      >
        {/* The repo and the edge's meaning stay in the row's spoken name; on screen they are on the card. */}
        {said && (
          <span className={styles.unseen} data-row-said>
            {said}
          </span>
        )}
        <RowLines layout={layout} facts={facts} />
        {/* A coordinator's roll-up of the sub-threads always drawn under it. */}
        {props.groupSize !== undefined && props.groupSize > 0 && (
          <div
            className={cx(styles.rollup, indented(layout) && styles.indent)}
            data-group-rollup={thread.id}
            data-needs-you={(props.groupNeedsYou ?? 0) > 0 || undefined}
          >
            <span className={styles.rollupWords}>{l10n.groupRollup(props.groupSize, props.groupWorking ?? 0, props.groupNeedsYou ?? 0)}</span>
          </div>
        )}
        {forkOf !== undefined && (
          <div className={cx(styles.fork, indented(layout) && styles.indent)} data-fork-of={thread.forkedFrom?.threadId}>
            <Split size={11} />
            <span className={styles.forkOf}>{l10n.fork.forkOf(forkOf)}</span>
          </div>
        )}
        {remoteHost && (
          <div className={cx(styles.fork, indented(layout) && styles.indent)} data-host-tag={remoteHost.environmentId}>
            <Laptop size={11} />
            <span className={styles.forkOf}>
              {remoteHost.offline ? l10n.environments.hostOffline(remoteHost.name) : remoteHost.name}
            </span>
          </div>
        )}
        {movingTo && (
          <div className={cx(styles.fork, indented(layout) && styles.indent)} data-moving-tag={move?.waiting ? "waiting" : "moving"}>
            <ArrowRightLeft size={11} />
            <span className={styles.forkOf}>{move?.waiting ? l10n.environments.waitingToMove(movingTo) : l10n.environments.moving(movingTo)}</span>
          </div>
        )}
        {props.shelfSays && (
          <div className={cx(styles.fork, indented(layout) && styles.indent)} data-shelf-says title={props.shelfTitle}>
            {thread.snoozed ? <AlarmClock size={11} /> : <BrushCleaning size={11} />}
            <span className={styles.forkOf}>{props.shelfSays}</span>
          </div>
        )}
        {props.tag && (
          <div className={cx(styles.fork, indented(layout) && styles.indent)} data-space-tag={props.tag.name}>
            <WorkspaceTile workspace={props.tag} size={11} />
            <span className={styles.forkOf}>{props.tag.label}</span>
          </div>
        )}
        <PluginRowActions thread={thread} className={styles.pluginActions} />
      </div>
    </HoverCard>
    {menuAt && (
      <ThreadMenu
        thread={thread}
        live={props.live}
        workspaceDir={workspaceDir}
        onScreen={onScreen}
        at={menuAt}
        onRename={() => setRenaming(true)}
        onDelete={() => setClosing(true)}
        onMergeBranch={() => setMerging(true)}
        onMergeBack={() => setMergingBack(true)}
        onClose={() => setMenuAt(null)}
      />
    )}
    {closing && <CloseThreadDialog thread={thread} workspaceDir={workspaceDir} onClose={() => setClosing(false)} />}
    {merging && <MergeBranchDialog thread={thread} onClose={() => setMerging(false)} />}
    {mergingBack && <MergeBackDialog thread={thread} onClose={() => setMergingBack(false)} />}
    </>
  );
});
