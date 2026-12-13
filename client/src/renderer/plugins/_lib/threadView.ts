// What a plugin reads of a thread (`cs.threads.list`): its record, and the
// app's live reading of it from the thread list (`ThreadListRow`): whether its
// agent works, waits on the operator or is done, and, with the git permission,
// its branches against their bases and its CI and pull or merge requests.
// Pure, so it can be tested without the store.
import type { ThreadListRow, ThreadRecord } from "../../../engine/wire.ts";

/** A thread as `cs.threads.list` answers it (docs/plugins/cs.d.ts `CS.Thread`). */
export type PluginThread = {
  id: string;
  title: string;
  folders: string[];
  archived: boolean;
  outcome: string | null;
  branches: { repo: string; branch: string; path: string; base: string | null }[];
  createdAt: string | null;
  /** The space it is in: the workspace's dir. */
  space: string | null;
  provider: string | null;
  /** The thread it is a sub-thread of. */
  parentId: string | null;
  coordinator: boolean;
  lastActiveAt: string | null;
  /** When its agent's last turn ended. */
  lastWorkedAt: string | null;
  workedMs: number;
  /** What its agent said it waits on the operator for; cleared when the operator next writes. */
  needsYou: string | null;
  /** Its agent filed the work as done, with this note; cleared when its next turn starts. */
  finished: string | null;
  /** A sub-thread's last report to its coordinator. */
  report: { text: string; at: string | null } | null;
  /** The app's live reading of it; null until the thread list has been read. */
  status: PluginThreadStatus | null;
  /** With permissions.git: its branches against their bases; null until read. */
  git?: PluginThreadGit | null;
  /** With permissions.git: its CI and pull or merge requests as last read; null when it has neither. */
  ci?: PluginThreadCi | null;
};

export type PluginThreadStatus = {
  /** The thread list's group: needsYou, working, inReview, pinned, recent, withChanges, idle or archived. */
  group: ThreadListRow["group"];
  /**
   * The line its row shows: questions, needsYou, waiting, conflicts (merging
   * its base would conflict), behindBase, ready (commits ahead of its base,
   * nothing in the way), merged, or worked (how long its agent worked); an
   * older engine says watching for a watch.
   */
  kind: ThreadListRow["status"]["kind"];
  /** Its agent is on a turn or watches background work, or was a few seconds ago. */
  working: boolean;
  /** Its agent waits on a tool approval, a question or a repo it asked for. */
  waitingOnYou: boolean;
  /** No session runs; the next message wakes it. */
  asleep: boolean;
  /** Background work runs (a monitor, a backgrounded command) between turns: working too. */
  watching: boolean;
  /** Uncommitted files, or commits not merged. */
  hasChanges: boolean;
  /** A review sub-thread of it is open. */
  inReview: boolean;
};

export type PluginThreadGit = {
  /** Commits on its branches not in their bases, and the bases' commits not in its branches. */
  ahead: number;
  behind: number;
  behindBase: number;
  base: string | null;
  /** Uncommitted files. */
  changed: number;
  /** Files that would conflict merging its base in. */
  conflictFiles: string[];
  /** Other open threads whose commits meet this one's: overlap (both change the files) or conflict. */
  overlaps: { threadId: string; kind: "overlap" | "conflict"; files: string[] }[];
  /** Its work is on its base branch (here or on origin) or in a tag, and nothing is left uncommitted. */
  landed: boolean;
  /** Where: `main`, `origin/main` or a tag's name. Empty until landed. */
  landedIn: string[];
};

export type PluginCiState = "failed" | "running" | "pending" | "passed" | "skipped";

export type PluginThreadCi = {
  /** The worst blocking state of every check. */
  state: PluginCiState | null;
  repos: { repo: string; branch: string; state: PluginCiState | null; checks: { name: string; state: PluginCiState; url: string | null; allowedToFail: boolean }[] }[];
  /** Its pull or merge requests: the open one per repo, else the landed one its branch is at. */
  requests: { repo: string; number: number | null; url: string | null; into: string | null; merged: boolean; mergeRequest: boolean }[];
};

const text = (v: unknown): string | null => (typeof v === "string" && v !== "" ? v : null);

function statusOf(row: ThreadListRow): PluginThreadStatus {
  return {
    group: row.group,
    kind: row.status.kind,
    working: row.working,
    waitingOnYou: row.waitingOnYou,
    asleep: row.asleep ?? false,
    watching: Boolean(row.watching),
    hasChanges: row.hasChanges,
    inReview: row.inReview,
  };
}

function gitOf(row: ThreadListRow): PluginThreadGit | null {
  const g = row.git;
  if (!g) return null;
  return {
    ahead: g.ahead,
    behind: g.behind,
    behindBase: g.behindBase,
    base: g.base ?? null,
    changed: g.changed,
    conflictFiles: [...g.conflictFiles],
    overlaps: (g.overlaps ?? []).map((o) => ({ threadId: o.threadId, kind: o.kind, files: [...o.files] })),
    landed: g.landed === true,
    landedIn: [...(g.landedIn ?? [])],
  };
}

function ciOf(row: ThreadListRow): PluginThreadCi | null {
  const ci = row.ci;
  if (!ci) return null;
  return {
    state: ci.state ?? null,
    repos: ci.repos.map((r) => ({
      repo: r.repo,
      branch: r.branch,
      state: r.state ?? null,
      checks: r.checks.map((c) => ({ name: c.name, state: c.state, url: c.url ?? null, allowedToFail: c.allowedToFail ?? false })),
    })),
    requests: ci.mergeRequests.map((m) => ({
      repo: m.repo,
      number: m.number ?? null,
      url: m.url ?? null,
      into: m.into ?? null,
      merged: m.merged,
      mergeRequest: m.saysMergeRequest,
    })),
  };
}

/** [t] as a plugin reads it, with [row] (its thread list row, if read) and the git and CI facts only when [git] is granted. */
export function pluginThread(t: ThreadRecord, row: ThreadListRow | undefined, space: string | null, git: boolean): PluginThread {
  const out: PluginThread = {
    id: t.id,
    title: t.title ?? "",
    folders: t.folders ?? [],
    archived: Boolean(t.archivedAt),
    outcome: t.outcome ?? null,
    branches: (t.worktrees ?? []).map((w) => ({ repo: w.folder, branch: w.branch, path: w.path, base: w.baseBranch ?? null })),
    createdAt: t.createdAt ?? null,
    space,
    provider: text(t.provider),
    parentId: text(t.parentId),
    coordinator: t.coordinator === true,
    lastActiveAt: text(t.lastActiveAt),
    lastWorkedAt: text(t.lastWorkedAt),
    workedMs: typeof t.workedMs === "number" ? t.workedMs : 0,
    needsYou: text(t.needsYou),
    finished: text(t.finished),
    report: text(t.lastReport) ? { text: t.lastReport!, at: text(t.lastReportAt) } : null,
    status: row ? statusOf(row) : null,
  };
  if (git) {
    out.git = row ? gitOf(row) : null;
    out.ci = row ? ciOf(row) : null;
  }
  return out;
}

/**
 * What of [rows] a plugin can see, as one string, so the runtime tells plugins
 * `threads` when a thread's live reading changes and not on every re-read.
 */
export function threadRowsKey(rows: Record<string, ThreadListRow>): string {
  return Object.values(rows)
    .map((r) => [r.id, JSON.stringify(statusOf(r)), JSON.stringify(gitOf(r)), JSON.stringify(ciOf(r))].join("|"))
    .sort()
    .join("\n");
}
