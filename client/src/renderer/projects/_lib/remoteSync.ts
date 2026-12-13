// Keeping the workspace's folders in step with their
// remotes. Fetch all fetches and fast-forwards every folder now; the sweep
// does the same every ten minutes while Settings > Git and Worktrees' "Keep remotes in
// sync" is on. Each folder keeps its last report, whose problems are the
// warnings on its project row. What is safe is the engine's (sync1).
import { useSyncExternalStore } from "react";

import type { RemoteSyncedReply } from "../../../engine/wire.ts";
import { l10n } from "../../l10n.ts";
import { leaf } from "../../lib/paths.ts";
import { settingOf } from "../../lib/settings.ts";
import { ask, getState, HOST_WINDOW, notify, startCheckoutThread, subscribeStore } from "../../store.ts";

/** Each sweep is one fetch per linked repo. */
const SWEEP_EVERY = 10 * 60_000;

/** So the workspace's first reads land first. */
const FIRST_SWEEP_AFTER = 20_000;

type SyncState = { reports: Record<string, RemoteSyncedReply>; syncing: string[]; sweeping: boolean };

let sync: SyncState = { reports: {}, syncing: [], sweeping: false };
const listeners = new Set<() => void>();

function set(next: Partial<SyncState>) {
  sync = { ...sync, ...next };
  for (const listener of listeners) listener();
}

export function useRemoteSync<T>(pick: (s: SyncState) => T): T {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => pick(sync),
  );
}

const canSync = () => getState().status?.capabilities?.includes("sync1") ?? false;

/** The open workspace's linked folders. */
function folders(): string[] {
  const s = getState();
  return s.workspaces.find((w) => w.workspaceDir === s.workspaceDir)?.folders ?? [];
}

async function syncFolder(folder: string): Promise<RemoteSyncedReply | null> {
  if (sync.syncing.includes(folder)) return null;
  set({ syncing: [...sync.syncing, folder] });
  try {
    const report = await ask({ type: "syncRemote", dir: folder }, "remoteSynced");
    set({ reports: { ...sync.reports, [folder]: report } });
    return report;
  } catch {
    // A refusal leaves the folder with its last report.
    return null;
  } finally {
    set({ syncing: sync.syncing.filter((f) => f !== folder) });
  }
}

const changed = (r: RemoteSyncedReply) => r.pulled || r.trunkUpdated;

/** Every folder at once, so one slow remote does not hold the others; a running sweep is left to finish. */
async function sweep(manual: boolean): Promise<void> {
  if (sync.sweeping || !canSync()) return;
  set({ sweeping: true });
  const list = folders();
  let reports: RemoteSyncedReply[] = [];
  try {
    reports = (await Promise.all(list.map(syncFolder))).filter((r): r is RemoteSyncedReply => r !== null);
  } finally {
    set({ sweeping: false });
  }
  // A folder no longer listed drops its report.
  const kept = new Set(folders());
  set({ reports: Object.fromEntries(Object.entries(sync.reports).filter(([folder]) => kept.has(folder))) });
  const pulled = reports.filter(changed).length;
  const problems = reports.filter((r) => r.problems.length > 0).length;
  if (manual) notify(problems > 0 ? "warning" : "success", [l10n.remoteSyncSummary(reports.length, pulled, problems)]);
  else if (pulled > 0) notify("success", [l10n.remoteSyncAutoPulled(pulled)]);
}

/** Fetch all: every folder now, whatever the setting says. */
export const syncAllRemotes = () => void sweep(true);

/** A row's Sync with Remote: that folder alone, saying nothing unless its row's warnings change. */
export const syncRemote = (folder: string) => void (canSync() && syncFolder(folder));

/** The engine sends at most this many status lines. */
const STATUS_LINE_CAP = 40;

/**
 * What Fix with agent hands over, written for
 * the agent and so not localized. THE RAILS ARE IN THE BRIEF because the
 * agent works in the operator's own checkout, not a worktree of its own: a
 * `reset --hard` here destroys work nothing else holds, and a merge or a
 * rebase is the operator's decision.
 */
function fixBrief(repoName: string, r: RemoteSyncedReply): string {
  const b: string[] = [];
  const gone = r.problems.includes("upstreamGone");
  b.push(`# Fix the git sync of ${repoName}`, "");
  b.push(
    "CommandSlate tried to bring this checkout in step with its remote and could not do it safely on its own. Work it out, in THIS checkout, and leave the repo in sync or explain exactly what blocks it.",
    "",
  );
  b.push("## The checkout", "");
  b.push(`- Path: \`${r.root}\``);
  b.push(`- Branch: ${r.branch == null ? "detached HEAD" : `\`${r.branch}\``}`);
  if (r.upstream != null) {
    b.push(`- Upstream: \`${r.upstream}\`${gone ? " (gone from the remote)" : ""}`);
    if (!gone) b.push(`- Ahead ${r.ahead ?? 0}, behind ${r.behind ?? 0} (after \`git fetch --prune\`)`);
  } else {
    b.push("- Upstream: none");
  }
  b.push(`- Working tree: ${r.dirty ? "has uncommitted changes" : "clean"}`);
  if (r.problems.includes("operationInProgress")) b.push("- A merge, rebase, cherry-pick or revert is part-way through");
  if (r.trunk != null) {
    if (r.trunk === r.branch) b.push(`- Trunk: \`${r.trunk}\` (the checked-out branch)`);
    else if (r.trunkUpstream != null) b.push(`- Trunk: \`${r.trunk}\` tracks \`${r.trunkUpstream}\`, ahead ${r.trunkAhead ?? 0}, behind ${r.trunkBehind ?? 0}`);
    else b.push(`- Trunk: \`${r.trunk}\` (no upstream)`);
  }
  b.push("", "## What stopped the sync", "");
  for (const problem of r.problems) {
    const said = describe(problem, r);
    if (said) b.push(`- ${said}`);
  }
  if (r.problems.length === 0) b.push("- Nothing was reported; re-read the state before acting.");
  const error = r.errorText?.trim() ?? "";
  if (error) b.push("", "git said:", "", "```", error, "```");
  if (r.statusLines.length > 0) {
    b.push("", "`git status --short` at the time:", "", "```", ...r.statusLines);
    if (r.statusLines.length >= STATUS_LINE_CAP) b.push("... (truncated)");
    b.push("```");
  }
  b.push("", "## How to work", "");
  b.push(
    "1. Start by re-reading the state yourself: `git status`, `git fetch --prune`, `git log --oneline --left-right @{upstream}...HEAD` (and the trunk's, when that is what is behind).",
  );
  b.push(
    "2. Uncommitted changes are the operator's work. Never discard them (no `reset --hard`, `checkout -- .`, `clean`, `stash drop`). To get them out of the way, commit them on the current branch or stash them with `git stash push -u -m \"sync-fix\"` and restore them afterwards.",
  );
  b.push(
    "3. A MERGE OR A REBASE NEEDS THE OPERATOR'S APPROVAL. When the branch or the trunk has diverged, say which commits are on each side, propose one way through (a fast-forward where possible, else a rebase or a merge) and ask with `ask_operator` before running it. The same goes for deleting a branch whose upstream is gone.",
  );
  b.push(
    "4. Never push, force-push, rewrite published history or change the remote configuration. A fetch or an auth failure is something to diagnose and report (the remote URL, the credential helper, the network); if a sign-in is needed, say so and stop.",
  );
  b.push("5. Finish by stating what the checkout is on now, ahead/behind counts, and anything left for the operator.");
  return b.join("\n") + "\n";
}

function describe(problem: string, r: RemoteSyncedReply): string | null {
  switch (problem) {
    case "fetchFailed":
      return "`git fetch --prune` failed, so nothing else was attempted.";
    case "dirtyBlocksPull":
      return `The remote is ${r.behind ?? 0} ahead and a fast-forward would be clean, but the working tree has uncommitted changes, so the pull was not run.`;
    case "diverged":
      return `The branch and its upstream have both moved (ahead ${r.ahead ?? 0}, behind ${r.behind ?? 0}): a pull would be a merge or a rebase.`;
    case "upstreamGone":
      return `The upstream \`${r.upstream ?? ""}\` no longer exists on the remote.`;
    case "operationInProgress":
      return "A merge, rebase, cherry-pick or revert is part-way through in this checkout (conflicts may be unresolved).";
    case "pullFailed":
      return "`git pull --ff-only` was safe by every fact read, but failed.";
    case "trunkDiverged":
      return `The trunk \`${r.trunk ?? ""}\` is behind \`${r.trunkUpstream ?? ""}\` by ${r.trunkBehind ?? 0} and ahead of it by ${r.trunkAhead ?? 0}, so it cannot be fast-forwarded.`;
    case "trunkUpdateFailed":
      return `Fast-forwarding the trunk \`${r.trunk ?? ""}\` to \`${r.trunkUpstream ?? ""}\` was refused by git (it may be checked out in another worktree).`;
    default:
      return null;
  }
}

/**
 * Fix with agent: a thread working in this checkout on the sync's findings,
 * forbidden by its brief to discard work or push.
 */
export async function fixWithAgent(folder: string): Promise<void> {
  const report = sync.reports[folder];
  if (!report) return;
  const repo = leaf(folder);
  const title = l10n.remoteSyncFixTitle(repo);
  try {
    await startCheckoutThread(title, folder, fixBrief(repo, report));
    notify("success", [l10n.remoteSyncFixStarted(title)]);
  } catch (e) {
    notify("error", [l10n.remoteSyncFixCouldNotStart(repo)], e instanceof Error ? e.message : String(e));
  }
}

let started = false;
/** The sweep, for the workspace window only: a popped-out thread leaves it to the main window. */
export function startRemoteSync(): void {
  if (started || !HOST_WINDOW) return;
  started = true;
  const auto = () => {
    if (settingOf(getState().settings, "autoSyncRemotes")) void sweep(false);
  };
  setTimeout(auto, FIRST_SWEEP_AFTER);
  setInterval(auto, SWEEP_EVERY);
  // Another workspace's reports are not this one's.
  let workspace = getState().workspaceDir;
  subscribeStore(() => {
    const now = getState().workspaceDir;
    if (now === workspace) return;
    workspace = now;
    set({ reports: {} });
  });
}

/** The first line of git's words: a row shows it, the tooltip carries the rest. */
const firstLine = (text: string | null | undefined) => {
  const t = text?.trim() ?? "";
  return t ? t.split("\n")[0]!.trim() : null;
};

/** One line per problem in [report], in the order to read them. */
export function syncWarnings(report: RemoteSyncedReply | undefined): string[] {
  if (!report) return [];
  const error = firstLine(report.errorText);
  return report.problems.flatMap((problem) => {
    switch (problem) {
      case "fetchFailed":
        return [l10n.remoteSyncFetchFailed(error ?? "")];
      case "dirtyBlocksPull":
        return [l10n.remoteSyncDirtyBlocksPull(report.behind ?? 0)];
      case "diverged":
        return [l10n.remoteSyncDiverged(report.upstream ?? "", report.ahead ?? 0, report.behind ?? 0)];
      case "upstreamGone":
        return [l10n.remoteSyncUpstreamGone(report.upstream ?? "")];
      case "operationInProgress":
        return [l10n.remoteSyncOperationInProgress];
      case "pullFailed":
        return [l10n.remoteSyncPullFailed(error ?? "")];
      case "trunkDiverged":
        return [l10n.remoteSyncTrunkDiverged(report.trunk ?? "", report.trunkUpstream ?? "", report.trunkAhead ?? 0, report.trunkBehind ?? 0)];
      case "trunkUpdateFailed":
        return [l10n.remoteSyncTrunkUpdateFailed(report.trunk ?? "", error ?? "")];
      default:
        // A problem a newer engine names that this client has no words for.
        return [];
    }
  });
}
