// Run Tools for the open workspace: what each checkout can run and the dev
// servers list, both the engine's (runt1), and what the operator does to a
// run. It keeps its own state beside the app's store and reads that store's
// workspace. A run's output is its PTY, shown as a terminal in the bottom
// panel, or as its tab in the open thread's deck when an agent's run is there.
import { useSyncExternalStore } from "react";

import type { RunCheckout, RunGroup, RunRow, RunTarget } from "../../../engine/wire.ts";
import { l10n } from "../../l10n.ts";
import {
  ask,
  failureReason,
  getState,
  hostsOfSpace,
  localSpaceOf,
  notify,
  openInBrowser,
  openTerminal,
  openDeckTabs,
  refreshSessions,
  selectDeckTerminal,
  showSurface,
  showTerminalPanel,
  subscribeStore,
  swapTerminal,
} from "../../store.ts";

export type { RunCheckout, RunGroup, RunRow, RunTarget };

export type RunToolsState = {
  /** The workspace the lists are of. */
  workspaceDir: string | null;
  /** Whether the bottom panel shows Run Tools beside its terminals. */
  open: boolean;
  /** Null until the first read. */
  checkouts: RunCheckout[] | null;
  groups: RunGroup[];
  /** Why the targets could not be read. */
  error: string | null;
  /** The runs and targets a request is out for, by session id or target key. */
  busy: readonly string[];
};

let runTools: RunToolsState = { workspaceDir: null, open: false, checkouts: null, groups: [], error: null, busy: [] };
const listeners = new Set<() => void>();

function put(patch: Partial<RunToolsState>): void {
  runTools = { ...runTools, ...patch };
  for (const listener of listeners) listener();
}

export function useRunTools<T>(pick: (s: RunToolsState) => T): T {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => pick(runTools),
  );
}

/** Seeds the state whole, for a story. */
export const seedRunTools = (patch: Partial<RunToolsState>) => put(patch);

export const ready = () => getState().status?.state === "ready" && (getState().status?.capabilities?.includes("runt1") ?? false);

/** A target's key while it starts: its checkout, stack and id. */
export const targetKey = (checkout: RunCheckout, target: RunTarget) => `${checkout.path}\n${target.stack}\n${target.id}`;

/** Every run in the list, the groups flattened. */
export const allRuns = (groups: readonly RunGroup[]): RunRow[] => groups.flatMap((g) => g.sessions);

/** The runs of [threadId]'s thread; with none, the workspace's own, started off any thread. */
export const runsOf = (groups: readonly RunGroup[], threadId?: string): RunRow[] => allRuns(groups.filter((g) => (g.threadId || undefined) === threadId));

/** The live run of [target] in [checkout], if one is going. */
export function liveRunOf(groups: readonly RunGroup[], target: RunTarget): RunRow | undefined {
  const title = `${target.project}:${target.action}`;
  return allRuns(groups).find((r) => r.running && r.dir === target.dir && r.title === title);
}

const busy = (id: string, on: boolean) => put({ busy: on ? [...runTools.busy, id] : runTools.busy.filter((b) => b !== id) });

/** The host each checkout of a thread on another computer is on, by its path there: where its targets start. */
const hostCheckouts = new Map<string, { environmentId: string; workspaceDir: string }>();

/**
 * What each connected host holding threads of [workspaceDir] answers [read]
 * with, for its threads only (its own clones are its operator's). A host
 * that does not answer is left out until the next read.
 */
async function fromHosts<T extends { threadId?: string }>(
  workspaceDir: string,
  read: (host: { environmentId: string; workspaceDir: string }) => Promise<T[]>,
): Promise<{ host: { environmentId: string; workspaceDir: string }; items: T[] }[]> {
  const s = getState();
  const lists = await Promise.all(
    hostsOfSpace(workspaceDir).map(async (host) => {
      try {
        const items = (await read(host)).filter((item) => !!item.threadId && s.remoteThreadHosts[item.threadId]?.environmentId === host.environmentId);
        return [{ host, items }];
      } catch {
        return [];
      }
    }),
  );
  return lists.flat();
}

export async function loadRunTargets(): Promise<void> {
  const workspaceDir = getState().workspaceDir;
  if (!workspaceDir || !ready()) return;
  try {
    // A thread on another computer has its worktrees there: what they can run is that computer's to say.
    const [reply, hosts] = await Promise.all([
      ask({ type: "runTargets", workspaceDir }, "runTargets"),
      fromHosts(workspaceDir, async (host) => (await ask({ type: "runTargets", workspaceDir: host.workspaceDir }, "runTargets", host.environmentId)).checkouts),
    ]);
    for (const { host, items } of hosts) for (const c of items) hostCheckouts.set(c.path, host);
    if (reply.workspaceDir === getState().workspaceDir) put({ checkouts: [...reply.checkouts, ...hosts.flatMap((h) => h.items)], error: null });
  } catch (e) {
    put({ checkouts: runTools.checkouts ?? [], error: failureReason(e) });
  }
}

export async function loadRuns(): Promise<void> {
  const workspaceDir = getState().workspaceDir;
  if (!workspaceDir || !ready()) return;
  try {
    const [reply, hosts] = await Promise.all([
      ask({ type: "runList", workspaceDir }, "runList"),
      fromHosts(workspaceDir, async (host) => (await ask({ type: "runList", workspaceDir: host.workspaceDir }, "runList", host.environmentId)).groups),
    ]);
    // Its runs' terminals are that computer's too: listed, they are known as its.
    if (hosts.some((h) => h.items.length > 0)) await refreshSessions();
    if (reply.workspaceDir !== getState().workspaceDir) return;
    put({ groups: [...reply.groups, ...hosts.flatMap((h) => h.items)] });
    openAwaited();
  } catch {
    // The next change reads it again.
  }
}

/** Shows or hides Run Tools in the bottom panel; shown, both lists are read again. */
export function toggleRunTools(): void {
  put({ open: !runTools.open });
  if (runTools.open) {
    void loadRunTargets();
    void loadRuns();
  }
}

/** Opens the bottom panel on Run Tools, as the bottom bar's dev servers count does. */
export function showRunTools(): void {
  showTerminalPanel();
  if (!runTools.open) toggleRunTools();
}

/**
 * A run's output: its tab in the open thread's deck when it has one there,
 * else a terminal in the bottom panel.
 */
export function showRunOutput(sessionId: string): void {
  if (openDeckTabs(getState()).ids.includes(sessionId)) {
    selectDeckTerminal(sessionId);
    showSurface("terminal");
    return;
  }
  void openTerminal({ sessionId });
}

/** The runs started for their page, by session id: what opens the address each prints. */
const awaitingUrl = new Map<string, (url: string) => void>();

/** Opens the page of each awaited run that has printed its address; one that ended first shows its output instead. */
function openAwaited(): void {
  for (const run of allRuns(runTools.groups)) {
    const open = awaitingUrl.get(run.sessionId);
    if (!open || (run.running && !run.url)) continue;
    awaitingUrl.delete(run.sessionId);
    if (run.running && run.url) open(run.url);
    else showRunOutput(run.sessionId);
  }
}

/**
 * Starts [target] in [checkout] and opens its output, or with [onUrl] only
 * the address it prints. [threadId] is whose run it is when the checkout is
 * no thread's own.
 */
export async function startTarget(checkout: RunCheckout, target: RunTarget, onUrl?: (url: string) => void, threadId?: string): Promise<void> {
  const workspaceDir = getState().workspaceDir;
  if (!workspaceDir) return;
  const key = targetKey(checkout, target);
  busy(key, true);
  try {
    // A checkout on another computer starts there, under that computer's folder for the space.
    const host = hostCheckouts.get(checkout.path);
    const reply = await ask(
      { type: "runStart", workspaceDir: host?.workspaceDir ?? workspaceDir, checkout: checkout.path, stack: target.stack, project: target.project, action: target.action, ...(threadId && { threadId }) },
      "runSession",
      host?.environmentId,
    );
    await refreshSessions();
    if (onUrl) awaitingUrl.set(reply.session.sessionId, onUrl);
    else showRunOutput(reply.session.sessionId);
    void loadRuns();
  } catch (e) {
    notify("error", [l10n.runDidNotStart(`${target.project}:${target.action}`), failureReason(e)]);
  } finally {
    busy(key, false);
  }
}

async function change(run: RunRow, type: "runStop" | "runRestart" | "runDismiss"): Promise<void> {
  busy(run.sessionId, true);
  // Stopped by hand, its end is no failure to show.
  awaitingUrl.delete(run.sessionId);
  try {
    const reply = await ask({ type, sessionId: run.sessionId }, "runSession");
    if (type === "runRestart") {
      await refreshSessions();
      swapTerminal(run.sessionId, reply.session.sessionId);
    }
    void loadRuns();
  } catch (e) {
    notify("error", [failureReason(e)]);
  } finally {
    busy(run.sessionId, false);
  }
}

export const stopRun = (run: RunRow) => change(run, "runStop");
export const restartRun = (run: RunRow) => change(run, "runRestart");
export const dismissRun = (run: RunRow) => change(run, "runDismiss");

/**
 * Opens a run's URL in its thread's Browser: one that runs on another
 * computer has its port forwarded from there, whichever thread is on screen.
 * A run of no thread opens in the deck on screen.
 */
export const openRunUrl = (url: string, threadId?: string) => (threadId ? openInBrowser(url, threadId) : openInBrowser(url));

let following: string | null = null;

/** Another workspace starts on empty lists, read once Run Tools shows. */
function follow(): void {
  const open = ready() ? getState().workspaceDir : null;
  if (open === following) return;
  following = open;
  awaitingUrl.clear();
  put({ workspaceDir: open, checkouts: null, groups: [], error: null, busy: [] });
  if (open) void loadRuns();
  if (open && runTools.open) void loadRunTargets();
}

/** Starts following the open workspace's runs; once, at boot. */
export function startRunTools(): void {
  subscribeStore(follow);
  window.commandslate.onEvent((event) => {
    if (event.type === "status" && event.status.state !== "ready") following = null;
    if (event.type !== "notice") return;
    // A host's notice names its own folder for the space.
    const space = "workspaceDir" in event.reply && typeof event.reply.workspaceDir === "string" ? localSpaceOf(event.environmentId, event.reply.workspaceDir) : undefined;
    if (!space || space !== runTools.workspaceDir) return;
    if (event.reply.type === "runsChanged") void loadRuns();
    // A thread's worktrees come and go with it.
    if (event.reply.type === "threadsChanged" && runTools.open) void loadRunTargets();
  });
  follow();
}
