// The open workspace's user plugins: the list the engine keeps (plugin1), the
// bodies of the panels on screen, and what the operator does to them. It
// keeps its own state beside the app's store and reads that store's
// workspace; the workspace window alone watches plugins/, since one engine
// connection serves every window and a second watch would replace the first.
import { useSyncExternalStore } from "react";

import type { UserPlugin, UserPluginSummary } from "../../../engine/wire.ts";
import { pluginIdOf, pluginSurface } from "../../deck/_lib/layout.ts";
import { l10n } from "../../l10n.ts";
import { ask, closeSurfacesWhere, getState, notify, POPPED_WINDOW, Refused, selectThread, showSurfaceOnThread, subscribeStore } from "../../store.ts";
import { ACTION_GAP_MS, encodedBytes, MAX_ACTION_BYTES } from "./limits.ts";

type UserPluginsState = {
  /** The workspace the list is of. */
  workspaceDir: string | null;
  /** Null until the first read of [workspaceDir]. */
  plugins: UserPluginSummary[] | null;
  /** The whole plugin for each panel held open, by id. */
  bodies: Readonly<Record<string, UserPlugin>>;
  /** Why a held panel's body could not be read, by id, until a read succeeds. */
  failed: Readonly<Record<string, string>>;
};

let plugins: UserPluginsState ={ workspaceDir: null, plugins: null, bodies: {}, failed: {} };
const listeners = new Set<() => void>();

function put(patch: Partial<UserPluginsState>): void {
  plugins = { ...plugins, ...patch };
  for (const listener of listeners) listener();
}

export function useUserPlugins<T>(pick: (s: UserPluginsState) => T): T {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => pick(plugins),
  );
}

/** A plugin may show in a deck: on, and its file readable. */
export const showable = (plugin: UserPluginSummary | undefined): plugin is UserPluginSummary => !!plugin && plugin.enabled && !plugin.broken;

const ready = () => getState().status?.state === "ready" && (getState().status?.capabilities?.includes("plugin1") ?? false);

/** The ids each workspace's list has held, so a plugin is announced once, when it is new. */
const seen = new Map<string, Set<string>>();

/** How many panels hold each plugin's body. */
const holds = new Map<string, number>();

/** Reads the list again; the workspace may have moved on by the reply, which is then dropped. */
export async function loadUserPlugins(): Promise<void> {
  const workspaceDir = getState().workspaceDir;
  if (!workspaceDir || !ready()) return;
  try {
    const reply = await ask({ type: "plugins", workspaceDir }, "plugins");
    apply(reply.workspaceDir, reply.plugins);
  } catch {
    // An unread list stays as it was; the next change reads it again.
  }
}

/**
 * Takes a new list in: announces a plugin first seen after the first read,
 * closes the tabs of plugins gone, off or broken, and rereads each panel on
 * screen whose revision moved.
 */
function apply(workspaceDir: string, list: UserPluginSummary[]): void {
  if (workspaceDir !== getState().workspaceDir) return;
  const first = !seen.has(workspaceDir);
  const known = seen.get(workspaceDir) ?? new Set<string>();
  seen.set(workspaceDir, known);
  const fresh = list.filter((m) => !known.has(m.id));
  for (const m of list) known.add(m.id);

  const byId = new Map(list.map((m) => [m.id, m]));
  const bodies = Object.fromEntries(Object.entries(plugins.bodies).filter(([id]) => showable(byId.get(id))));
  put({ workspaceDir, plugins: list, bodies });
  // Every tab of a plugin this list cannot show closes, the first read after a
  // switch too, since a plugin may have gone while another workspace was open.
  // Only this workspace's thread decks: another workspace's plugin may share an id.
  const decks = new Set(getState().threads.map((t) => `thread:${t.id}`));
  closeSurfacesWhere(
    (surface) => {
      const id = pluginIdOf(surface);
      return id !== null && !showable(byId.get(id));
    },
    (key) => decks.has(key),
  );
  for (const id of holds.keys()) {
    const m = byId.get(id);
    if (showable(m) && plugins.bodies[id]?.revision !== m.revision) void loadPlugin(id);
  }
  if (!first) for (const m of fresh) announce(m);
}

/**
 * A new deck plugin opens in the deck of the thread that made it (a chat plugin
 * is drawn in its chat); the operator is told unless that thread is on
 * screen, where the tab or the chat itself shows it.
 */
function announce(plugin: UserPluginSummary): void {
  if (!showable(plugin)) return;
  const { threads, view, threadId } = getState();
  const owner = threads.find((t) => t.id === plugin.createdBy.threadId);
  // A popped thread's window holds no plugin panels; the workspace window opens and tells.
  if (!owner || POPPED_WINDOW) return;
  if (plugin.placement === "deck") showSurfaceOnThread(owner.id, pluginSurface(plugin.id));
  if (view === "thread" && threadId === owner.id) return;
  const line = l10n.plugins.user.created(owner.title || l10n.untitled, plugin.name);
  notify("success", [line], undefined, { label: l10n.plugins.user.showNotice, run: () => selectThread(owner.id) });
}

/** A chat plugin's Open in deck: its tab in front on the deck of the thread that made it, that thread opened first when another is shown. */
export function openPluginInDeck(pluginId: string): void {
  const plugin = plugins.plugins?.find((m) => m.id === pluginId);
  if (!showable(plugin) || POPPED_WINDOW) return;
  const owner = plugin.createdBy.threadId;
  if (!getState().threads.some((t) => t.id === owner)) return;
  const { view, threadId } = getState();
  if (view !== "thread" || threadId !== owner) selectThread(owner);
  showSurfaceOnThread(owner, pluginSurface(pluginId));
}

/** Reads one plugin whole for its panel. */
async function loadPlugin(pluginId: string): Promise<void> {
  const workspaceDir = getState().workspaceDir;
  if (!workspaceDir || !ready()) return;
  try {
    const { plugin } = await ask({ type: "plugin", workspaceDir, pluginId }, "plugin");
    if (getState().workspaceDir !== workspaceDir || !holds.has(pluginId)) return;
    const { [pluginId]: _cleared, ...failed } = plugins.failed;
    put({ bodies: { ...plugins.bodies, [pluginId]: plugin }, failed });
  } catch (e) {
    if (e instanceof Refused && e.code === "unknownPlugin") return void loadUserPlugins();
    // Said in the panel rather than left blank; the next change to the plugin reads it again.
    if (getState().workspaceDir === workspaceDir && holds.has(pluginId))
      put({ failed: { ...plugins.failed, [pluginId]: e instanceof Error ? e.message : String(e) } });
  }
}

/** A panel on screen holds its plugin's body; the last to let go drops it. */
export function holdPlugin(pluginId: string): () => void {
  holds.set(pluginId, (holds.get(pluginId) ?? 0) + 1);
  if (!plugins.bodies[pluginId]) void loadPlugin(pluginId);
  return () => {
    const left = (holds.get(pluginId) ?? 1) - 1;
    if (left > 0) return void holds.set(pluginId, left);
    holds.delete(pluginId);
    const { [pluginId]: _gone, ...rest } = plugins.bodies;
    const { [pluginId]: _why, ...failed } = plugins.failed;
    put({ bodies: rest, failed });
  };
}

/** The operator's switch for a plugin; off, its tabs close in every deck. */
export async function setPluginEnabled(pluginId: string, enabled: boolean): Promise<void> {
  const workspaceDir = getState().workspaceDir;
  if (!workspaceDir) return;
  const reply = await ask({ type: "setPluginEnabled", workspaceDir, pluginId, enabled }, "plugins");
  apply(reply.workspaceDir, reply.plugins);
}

/** Deletes a plugin's file; its tabs close in every deck. */
export async function deletePlugin(pluginId: string): Promise<void> {
  const workspaceDir = getState().workspaceDir;
  if (!workspaceDir) return;
  const reply = await ask({ type: "deletePlugin", workspaceDir, pluginId }, "plugins");
  apply(reply.workspaceDir, reply.plugins);
}

/**
 * Saves what the operator typed or ticked over [revision], the one the panel
 * showed. Returns the new revision, or null when it was not saved: an agent
 * wrote first (the panel is then reread, and the agent's write wins) or the
 * engine refused it.
 */
export async function savePluginData(pluginId: string, revision: number, dataModel: Record<string, unknown>): Promise<number | null> {
  const workspaceDir = getState().workspaceDir;
  if (!workspaceDir) return null;
  try {
    const saved = await ask({ type: "savePluginData", workspaceDir, pluginId, revision, dataModel }, "pluginSaved");
    const body = plugins.bodies[pluginId];
    if (body && getState().workspaceDir === workspaceDir) put({ bodies: { ...plugins.bodies, [pluginId]: { ...body, revision: saved.revision, dataModel } } });
    return saved.revision;
  } catch (e) {
    if (e instanceof Refused && e.code === "pluginConflict") void loadPlugin(pluginId);
    return null;
  }
}

/** When each plugin's last action went, for the gap between two. */
const lastAction = new Map<string, number>();

/** Hands an action in [pluginId]'s panel to the thread that made it, as a chat turn; one too soon after the last is dropped. */
export async function sendPluginAction(pluginId: string, action: Record<string, unknown>, dataModel: Record<string, unknown>): Promise<void> {
  const workspaceDir = getState().workspaceDir;
  const name = plugins.plugins?.find((m) => m.id === pluginId)?.name ?? pluginId;
  if (!workspaceDir) return;
  const now = Date.now();
  if (now - (lastAction.get(pluginId) ?? -Infinity) < ACTION_GAP_MS) return;
  lastAction.set(pluginId, now);
  // The envelope alone is capped, as the guard and the engine cap it; the data model goes under its own limit.
  if (encodedBytes(action) > MAX_ACTION_BYTES) return notify("error", [l10n.plugins.user.actionNotSent(name)]);
  try {
    await ask({ type: "pluginAction", workspaceDir, pluginId, action, dataModel }, "ok");
  } catch (e) {
    const gone = e instanceof Refused && e.code === "unknownThread";
    notify("error", [gone ? l10n.plugins.user.actionOwnerGone(name) : l10n.plugins.user.actionNotSent(name)], e instanceof Error ? e.message : undefined);
  }
}

/** The key the watch and the list follow: the workspace, while the engine is up and serves plugins. */
let following: string | null = null;

function follow(): void {
  const open = getState().workspaceDir;
  // A lost engine keeps the list it had; another workspace starts on none.
  if (open !== plugins.workspaceDir) put({ workspaceDir: open, plugins: null, bodies: {}, failed: {} });
  const workspaceDir = ready() ? open : null;
  if (workspaceDir === following) return;
  following = workspaceDir;
  if (!workspaceDir) return;
  if (!POPPED_WINDOW) void ask({ type: "watchPlugins", workspaceDir }, "ok").catch(() => undefined);
  void loadUserPlugins();
}

/** Starts following the open workspace's plugins; once, at boot. */
export function startUserPlugins(): void {
  subscribeStore(follow);
  window.commandslate.onEvent((event) => {
    if (event.type === "status" && event.status.state !== "ready") following = null;
    if (event.type === "notice" && event.reply.type === "pluginsChanged" && event.reply.workspaceDir === plugins.workspaceDir) void loadUserPlugins();
  });
  follow();
}
