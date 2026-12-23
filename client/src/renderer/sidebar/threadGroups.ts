import type { ThreadListRow, ThreadRecord } from "../../engine/wire.ts";
import { folderName, leaf } from "../lib/paths.ts";
import { l10n } from "../l10n.ts";

type GroupKey = Exclude<ThreadListRow["group"], "archived">;

type ThreadGroup = { key: GroupKey; label: string; threads: ThreadRecord[] };

/** A thread's repos as the list's first line: the first, then how many more. */
export function repoLine(thread: ThreadRecord): string {
  const folders = thread.folders ?? [];
  if (folders.length === 0) return "";
  const first = folderName(thread, folders[0]!);
  return folders.length === 1 ? first : l10n.rowRepoMore(first, folders.length - 1);
}

/** A thread's branches as one line: the first, then how many more differ from it. */
export function branchLine(thread: ThreadRecord): string {
  const branches = [...new Set((thread.worktrees ?? []).map((w) => w.branch).filter(Boolean))] as string[];
  if (branches.length === 0) return "";
  return branches.length === 1 ? branches[0]! : l10n.rowRepoMore(branches[0]!, branches.length - 1);
}

/** Whether [thread] is a new thread to the list: open, with no branch cut yet. It leads the list, on one line. */
export const isNewThread = (thread: ThreadRecord): boolean => !thread.archivedAt && branchLine(thread) === "";

/** A repo's own colour for its dot: the same folder is the same colour in every row. */
export function repoHue(folder: string): string {
  let hash = 0;
  for (const char of leaf(folder).toLowerCase()) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return `hsl(${hash % 360} 62% 62%)`;
}

const newest = (a: ThreadRecord, b: ThreadRecord) => (b.lastActiveAt ?? b.createdAt ?? "").localeCompare(a.lastActiveAt ?? a.createdAt ?? "");

/**
 * The parent [thread] is drawn under among [byId], or none for a row of its
 * own. A sub-thread rides under its parent wherever the parent is drawn, at
 * any depth, while the two are both open or both archived. One archived
 * alone leaves its open parent for a row of its own in the Archive; an open
 * one whose parent is archived, which the engine restores with its subtree,
 * stands as a row in the list until then. So does one whose parent is gone,
 * or whose parents loop.
 */
function parentOf(thread: ThreadRecord, byId: ReadonlyMap<string, ThreadRecord>): ThreadRecord | undefined {
  const parent = thread.parentId ? byId.get(thread.parentId) : undefined;
  if (!parent || !parent.archivedAt !== !thread.archivedAt) return undefined;
  const seen = new Set([thread.id]);
  for (let up: ThreadRecord | undefined = parent; up?.parentId; up = byId.get(up.parentId)) {
    if (seen.has(up.id)) return undefined;
    seen.add(up.id);
  }
  return parent;
}

/**
 * The threads the list draws as rows, and each one's sub-threads in the
 * order they were started, keyed by parent at any depth (parentOf says
 * which nests where). Open and archived rows alike: the list takes the
 * open ones, the Archive the archived ones, each with its whole subtree.
 */
export function nestThreads(threads: ThreadRecord[]): { top: ThreadRecord[]; subThreads: Map<string, ThreadRecord[]> } {
  const byId = new Map(threads.map((t) => [t.id, t]));
  const subThreads = new Map<string, ThreadRecord[]>();
  const top: ThreadRecord[] = [];
  for (const thread of threads) {
    const parent = parentOf(thread, byId);
    if (!parent) top.push(thread);
    else subThreads.set(parent.id, [...(subThreads.get(parent.id) ?? []), thread]);
  }
  const started = (a: ThreadRecord, b: ThreadRecord) => (a.createdAt ?? "").localeCompare(b.createdAt ?? "");
  for (const list of subThreads.values()) list.sort(started);
  return { top, subThreads };
}

/** The archive's rows among [top] (nestThreads' rows), newest first; their sub-threads ride under them. It has its own bar at the list's foot. */
export function archivedThreads(top: ThreadRecord[]): ThreadRecord[] {
  return top.filter((t) => t.archivedAt).sort(newest);
}

/** Every thread under [id] in [subThreads], at any depth, parents before their sub-threads. */
export function subtreeOf(id: string, subThreads: ReadonlyMap<string, ThreadRecord[]>): ThreadRecord[] {
  return (subThreads.get(id) ?? []).flatMap((sub) => [sub, ...subtreeOf(sub.id, subThreads)]);
}

const LABELS: Record<GroupKey, () => string> = {
  needsYou: () => l10n.groupNeedsYou,
  working: () => l10n.groupWorking,
  inReview: () => l10n.groupInReview,
  pinned: () => l10n.groupPinned,
  recent: () => l10n.groupRecent,
  withChanges: () => l10n.groupWithChanges,
  idle: () => l10n.groupIdle,
};

/**
 * The list's groups as the engine's `threadList` orders them: Needs you,
 * Working, In review, Pinned, Recent, With changes and Idle, newest first in
 * each. A thread the engine has not listed yet, just made, leads Recent.
 */
export function groupThreads(threads: ThreadRecord[], rows: ThreadListRow[]): ThreadGroup[] {
  const byId = new Map(threads.filter((t) => !t.archivedAt).map((t) => [t.id, t]));
  const groups = new Map<GroupKey, ThreadRecord[]>(Object.keys(LABELS).map((key) => [key as GroupKey, []]));
  const listed = new Set<string>();
  for (const row of rows) {
    const thread = byId.get(row.id);
    if (!thread || row.group === "archived") continue;
    listed.add(row.id);
    groups.get(row.group)!.push(thread);
  }
  const unlisted = [...byId.values()].filter((t) => !listed.has(t.id)).sort(newest);
  groups.get("recent")!.unshift(...unlisted);
  return [...groups]
    .filter(([, list]) => list.length > 0)
    .map(([key, list]) => ({ key, label: LABELS[key](), threads: list }));
}
