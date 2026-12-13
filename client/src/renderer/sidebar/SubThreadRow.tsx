import { Fragment, memo, useMemo, useState } from "react";

import type { ThreadRecord } from "../../engine/wire.ts";
import { requestRef } from "../ci/ci.ts";
import { l10n } from "../l10n.ts";
import { modelName, providerName } from "../providers/providers.ts";
import { getState, isPuttingToSleep, openSpaceThread, providerById, renameThread, selectThread, useStore } from "../store.ts";
import { Field } from "../ui/Field.tsx";
import { RowLines, type RowFacts } from "./_components/RowLines.tsx";
import { subRowLines, useSubRowLayout } from "./rowLayout.ts";
import { HoverCard } from "../ui/HoverCard.tsx";
import { CloseThreadDialog } from "./_components/CloseThreadDialog.tsx";
import { MergeBranchDialog } from "./_components/MergeBranchDialog.tsx";
import { ThreadCard } from "./_components/ThreadCard.tsx";
import { ThreadMenu } from "./_components/ThreadMenu.tsx";
import { PluginRowActions } from "../plugins/_components/PluginMenuItems.tsx";
import rowStyles from "./ThreadRow.module.scss";
import { markClick, useMarked } from "./marks.ts";
import { useRowFill } from "./rowFill.ts";
import { rowWord } from "./rowStatus.ts";
import { rollupOf, type SubNode } from "./spaceList.ts";
import { branchLine, repoLine } from "./threadGroups.ts";
import styles from "./SubThreadRow.module.scss";

/**
 * A sub-thread under its coordinator's or its bot's row, indented, laid
 * out as Settings > Appearance > Sub-thread rows says (rowLayout.ts).
 * Unless changed, one line: its provider's mark and its title. Open, it
 * takes a second line: what it says of itself and its branch. Everything
 * else is on the same hover card and menu a thread row has. Memoised as a
 * thread row is.
 */
export const SubThreadRow = memo(function SubThreadRow(props: {
  thread: ThreadRecord;
  current: boolean;
  live: boolean;
  /** The space the thread is in; the one on screen unless given. */
  workspaceDir?: string;
  /** False for another space's sub-thread, as Elsewhere shows one. */
  onScreen?: boolean;
  /** Drawn in the Archive, where every row is archived: not dimmed or marked as one. */
  inArchive?: boolean;
  /** Its own sub-threads, drawn under it: how many, and how many work and wait on the operator. */
  groupSize?: number;
  groupWorking?: number;
  groupNeedsYou?: number;
}) {
  const { thread, workspaceDir } = props;
  const onScreen = props.onScreen ?? true;
  const open = () => (onScreen ? selectThread(thread.id) : workspaceDir && openSpaceThread(workspaceDir, thread.id));
  const [menuAt, setMenuAt] = useState<{ x: number; y: number } | null>(null);
  const [closing, setClosing] = useState(false);
  const [merging, setMerging] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [title, setTitle] = useState(thread.title ?? "");
  const marked = useMarked(thread.id);
  const fill = useRowFill();
  const listed = useStore((s) => s.threadRows[thread.id]);
  const puttingToSleep = useStore((s) => isPuttingToSleep(s, thread.id));
  const status = useMemo(() => rowWord(listed?.status, thread.workedMs, listed?.watching), [listed, thread.workedMs]);
  const work = useStore((s) => s.threadWork[thread.id]);
  const layout = useSubRowLayout();
  // What its chat runs on, by the model's own name, as a thread row says it.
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
            if (e.key === "Escape") (setTitle(thread.title ?? ""), setRenaming(false));
          }}
        />
      </div>
    );
  }
  const archived = !!thread.archivedAt && !props.inArchive;
  const busy = props.live && !thread.needsYou && !archived;
  const request = listed?.ci?.mergeRequests[0];
  const facts: RowFacts = {
    title: thread.title || l10n.untitled,
    provider: listed?.model?.provider ?? thread.provider,
    busy,
    needsYou: !!thread.needsYou && !archived,
    status,
    work,
    asleep: listed?.asleep,
    isPuttingToSleep: puttingToSleep,
    workedMs: thread.workedMs,
    ci: listed?.ci?.state,
    repo: repoLine(thread),
    branch: branchLine(thread),
    request: request && { ref: requestRef(request), merged: request.merged },
    model,
    lastActiveAt: thread.lastActiveAt,
  };
  // The lines past the title's, on the open sub-thread or on every one, as Settings has them.
  const drawn = subRowLines(layout, props.current);
  return (
    <>
      <HoverCard card={() => <ThreadCard thread={thread} live={props.live} />} disabled={menuAt !== null}>
        <div
          className={styles.row}
          role="button"
          tabIndex={0}
          aria-current={props.current}
          aria-selected={marked || undefined}
          data-thread={thread.id}
          data-sub-thread
          data-tone={thread.needsYou && !archived ? "needsYou" : undefined}
          data-archived={archived || undefined}
          data-fill={fill}
          onContextMenu={(e) => (e.preventDefault(), setMenuAt({ x: e.clientX, y: e.clientY }))}
          onClick={(e) => (onScreen ? markClick(e, thread.id, getState().threadId) || open() : open())}
          onKeyDown={(e) => e.key === "Enter" && open()}
          onDoubleClick={(e) => !(e.shiftKey || e.metaKey || e.ctrlKey) && setRenaming(true)}
        >
          <RowLines layout={drawn} facts={facts} />
          {/* Archived alone, it stays under its parent, dimmed, with a word that says so. */}
          {archived && (
            <span className={styles.archived} data-archived-mark>
              {l10n.subThreadNesting.archived}
            </span>
          )}
          {/* A sub-thread's own sub-threads roll up on it, as a coordinator's do on its row. */}
          {props.groupSize !== undefined && props.groupSize > 0 && (
            <span className={styles.rollup} data-group-rollup={thread.id} data-needs-you={(props.groupNeedsYou ?? 0) > 0 || undefined}>
              {l10n.groupRollup(props.groupSize, props.groupWorking ?? 0, props.groupNeedsYou ?? 0)}
            </span>
          )}
          <PluginRowActions thread={thread} className={rowStyles.pluginActions} />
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
          onClose={() => setMenuAt(null)}
        />
      )}
      {closing && <CloseThreadDialog thread={thread} workspaceDir={workspaceDir} onClose={() => setClosing(false)} />}
      {merging && <MergeBranchDialog thread={thread} onClose={() => setMerging(false)} />}
    </>
  );
});

/**
 * A parent's sub-threads under its row, wherever it is drawn (the list, a
 * bot's threads, another space's waiting rows): each a sub-thread row with
 * its own roll-up, its own sub-threads a step further in, at any depth.
 */
export function SubThreads(props: { parent: string; subs: SubNode[]; workspaceDir?: string; onScreen?: boolean; inArchive?: boolean }) {
  const onScreen = props.onScreen ?? true;
  const current = useStore((s) => (onScreen && s.view === "thread" ? s.threadId : null));
  const live = useStore((s) => s.threadRows);
  if (props.subs.length === 0) return null;
  return (
    <div className={styles.group} data-group={props.parent}>
      {props.subs.map((node) => {
        const rollup = node.subs.length > 0 ? rollupOf(node.subs) : undefined;
        return (
          <Fragment key={node.thread.id}>
            <SubThreadRow
              thread={node.thread}
              current={current === node.thread.id}
              live={onScreen && (live[node.thread.id]?.working ?? false)}
              workspaceDir={props.workspaceDir}
              onScreen={onScreen}
              inArchive={props.inArchive}
              groupSize={rollup?.total}
              groupWorking={rollup?.working}
              groupNeedsYou={rollup?.needsYou}
            />
            <SubThreads parent={node.thread.id} subs={node.subs} workspaceDir={props.workspaceDir} onScreen={onScreen} inArchive={props.inArchive} />
          </Fragment>
        );
      })}
    </div>
  );
}
