// What installed plugins hang on the app's own controls: items in its
// right-click menus, icon buttons on thread rows, buttons beside a composer
// and slash commands in it. Each is drawn by the app; a click only sends the
// plugin an event naming what it was on (the target), with no more of it
// than the plugin's permissions let it see. A plugin turned off, or one the
// watchdog gave up on, shows none.
import type {
  ComposerPlace,
  InstalledPlugin,
  MenuPlace,
  MenuWhen,
  PluginComposerSpec,
  PluginManifest,
  PluginMenuSpec,
  PluginRowActionSpec,
  PluginSlashSpec,
} from "../../../shared/plugins.ts";
import { createContext } from "react";

import type { ThreadRecord } from "../../../engine/wire.ts";
import { leaf } from "../../lib/paths.ts";
import { getState } from "../../store.ts";
import type { CardTarget, PluginsState } from "./plugins.ts";
import { emitTo } from "./runtime.ts";

/** The chat a message's menu or a composer is in, for the targets plugins are sent; none outside a thread's or teammate's chat. */
export const PluginChatTarget = createContext<CardTarget | null>(null);

/** A chat's `thread:<id>` or `teammate:<id>`, split. */
export function chatOf(target: CardTarget): { kind: "thread" | "teammate"; id: string } {
  const at = target.indexOf(":");
  return { kind: target.slice(0, at) as "thread" | "teammate", id: target.slice(at + 1) };
}

/** A plugin's items in one menu, and how many plugins' groups a menu shows. */
export const MENU_ITEMS_PER_PLUGIN = 6;
export const MENU_PLUGINS = 8;
/** Plugin buttons on one thread row, and beside one composer. */
export const ROW_ACTIONS = 3;
export const COMPOSER_BUTTONS = 6;
/** A message's text, as a menu's target carries it. */
export const MESSAGE_TEXT_CAP = 4000;

/** What a menu was opened on, whole; `visibleTarget` cuts it to what one plugin may see. */
export type MenuTarget =
  | { kind: "thread"; id: string; title: string; branch: string | null; repos: string[] }
  | { kind: "message"; threadId?: string; teammateId?: string; messageId: string; role: "user" | "assistant"; text: string }
  | { kind: "file"; path: string; repo: string | null }
  | { kind: "repo"; name: string; path: string; remote: string | null }
  | { kind: "teammate"; id: string; name: string }
  | { kind: "terminal"; id: string; title: string };

/**
 * [target] as [manifest]'s plugin is sent it. Ids, names and roles always go;
 * a thread's title, branch and repos, a message's text, and a repo's path and
 * remote only with `permissions.threads`. A file's path and repo always go:
 * they are what the item was chosen on. Each says its `kind`.
 */
export function visibleTarget(manifest: PluginManifest, target: MenuTarget): Record<string, unknown> {
  return { kind: target.kind, ...visibleFields(manifest, target) };
}

function visibleFields(manifest: PluginManifest, target: MenuTarget): Record<string, unknown> {
  const reads = Boolean(manifest.permissions?.threads);
  switch (target.kind) {
    case "thread":
      return reads ? { id: target.id, title: target.title, branch: target.branch, repos: target.repos } : { id: target.id };
    case "message": {
      const at = target.threadId !== undefined ? { threadId: target.threadId } : { teammateId: target.teammateId };
      const base = { ...at, messageId: target.messageId, role: target.role };
      if (!reads) return base;
      const capped = target.text.length > MESSAGE_TEXT_CAP;
      return { ...base, text: capped ? target.text.slice(0, MESSAGE_TEXT_CAP) : target.text, capped };
    }
    case "file":
      return { path: target.path, repo: target.repo };
    case "repo":
      return reads ? { name: target.name, path: target.path, remote: target.remote } : { name: target.name };
    case "teammate":
      return { id: target.id, name: target.name };
    case "terminal":
      return { id: target.id, title: target.title };
  }
}

/** A thread as a menu's, a row action's or a composer's target. */
export function threadTarget(thread: ThreadRecord): MenuTarget {
  return {
    kind: "thread",
    id: thread.id,
    title: thread.title ?? "",
    branch: thread.worktrees?.[0]?.branch ?? null,
    repos: (thread.folders ?? []).map((f) => leaf(f)),
  };
}

/**
 * The chat a composer is in, as [manifest]'s plugin is sent it: a thread's as
 * its menu target, a teammate's its id and name. Null once it is gone.
 */
export function composerTarget(manifest: PluginManifest, chat: CardTarget): Record<string, unknown> | null {
  const { kind, id } = chatOf(chat);
  const s = getState();
  if (kind === "teammate") {
    const mate = s.team.find((m) => m.id === id);
    return mate ? visibleTarget(manifest, { kind: "teammate", id, name: mate.name }) : null;
  }
  const thread = s.threads.find((t) => t.id === id);
  return thread ? visibleTarget(manifest, threadTarget(thread)) : null;
}

/** Whether every field [when] names matches [visible]'s; a field the plugin cannot see never does. */
export function whenMatches(when: MenuWhen | undefined, visible: Record<string, unknown>): boolean {
  if (!when) return true;
  return Object.entries(when).every(([key, want]) => {
    if (!(key in visible)) return false;
    const have = visible[key];
    if (Array.isArray(want)) return Array.isArray(have) ? have.some((h) => want.includes(String(h))) : want.includes(String(have));
    return Array.isArray(have) ? have.includes(want) : have === want;
  });
}

/** The plugins whose items show: on, with logic to run, and not given up on by the watchdog; by name. */
export function livePlugins(s: Pick<PluginsState, "installed" | "stalled">): InstalledPlugin[] {
  return (s.installed ?? [])
    .filter((p) => p.enabled && p.runs !== false && !(p.manifest.id in s.stalled))
    .sort((a, b) => a.manifest.name.localeCompare(b.manifest.name) || a.manifest.id.localeCompare(b.manifest.id));
}

export type MenuGroup = { plugin: string; name: string; icon: InstalledPlugin["manifest"]["icon"]; items: PluginMenuSpec[]; target: Record<string, unknown> };

/** Each plugin's items for a menu on [target] at [where], capped, as groups under the plugin's name. */
export function menuGroups(s: Pick<PluginsState, "installed" | "stalled">, where: MenuPlace, target: MenuTarget): MenuGroup[] {
  return livePlugins(s)
    .flatMap((p): MenuGroup[] => {
      const visible = visibleTarget(p.manifest, target);
      const items = (p.manifest.contributes?.menus ?? []).filter((m) => m.where.includes(where) && whenMatches(m.when, visible)).slice(0, MENU_ITEMS_PER_PLUGIN);
      return items.length > 0 ? [{ plugin: p.manifest.id, name: p.manifest.name, icon: p.manifest.icon, items, target: visible }] : [];
    })
    .slice(0, MENU_PLUGINS);
}

/** A plugin's menu item was chosen: `menu` `{ id, where, target }`. A repo's remote, which its row does not know, is read first. */
export async function chooseMenuItem(group: MenuGroup, id: string, where: MenuPlace): Promise<void> {
  const target = where === "repo" && group.target.remote === null && typeof group.target.path === "string" ? { ...group.target, remote: await remoteOf(group.target.path) } : group.target;
  emitTo(group.plugin, "menu", { id, where, target });
}

/** The origin of the open workspace's repo at [path], as cs.repos.list has it; null when it has none or cannot be read. */
async function remoteOf(path: string): Promise<string | null> {
  const s = getState();
  const ws = s.workspaces.find((w) => w.workspaceDir === s.workspaceDir);
  if (!ws) return null;
  try {
    return (await window.commandslate.workspaceRepos(ws.root ?? null, ws.folders ?? [])).find((r) => r.path === path)?.remote ?? null;
  } catch {
    return null;
  }
}

export type RowAction = { plugin: string; name: string; action: PluginRowActionSpec };

/** The icon buttons plugins put on thread rows, capped. */
export function rowActions(s: Pick<PluginsState, "installed" | "stalled">): RowAction[] {
  return livePlugins(s)
    .flatMap((p) => (p.manifest.contributes?.rowActions ?? []).map((action) => ({ plugin: p.manifest.id, name: p.manifest.name, action })))
    .slice(0, ROW_ACTIONS);
}

/** A row action was clicked on [target]: `rowAction` `{ id, where, target }`, as a menu item's. */
export function chooseRowAction(s: Pick<PluginsState, "installed">, row: RowAction, target: MenuTarget): void {
  const manifest = s.installed?.find((p) => p.manifest.id === row.plugin)?.manifest;
  if (manifest) emitTo(row.plugin, "rowAction", { id: row.action.id, where: target.kind, target: visibleTarget(manifest, target) });
}

export type ComposerButton = { plugin: string; name: string; button: PluginComposerSpec };

const placed = (where: ComposerPlace[] | undefined, place: ComposerPlace) => where === undefined || where.includes(place);

/** The buttons plugins put beside a composer in a [place]'s chat, capped. */
export function composerButtons(s: Pick<PluginsState, "installed" | "stalled">, place: ComposerPlace): ComposerButton[] {
  return livePlugins(s)
    .flatMap((p) => (p.manifest.contributes?.composer ?? []).filter((b) => placed(b.where, place)).map((button) => ({ plugin: p.manifest.id, name: p.manifest.name, button })))
    .slice(0, COMPOSER_BUTTONS);
}

export type PluginSlash = { plugin: string; name: string; command: PluginSlashSpec };

/**
 * The slash commands plugins add in a [place]'s chat. A name [taken] by the
 * chat's own list (a CLI's commands, listed as it starts) stays the chat's;
 * of two plugins with one name, the first by name keeps it.
 */
export function slashCommands(s: Pick<PluginsState, "installed" | "stalled">, place: ComposerPlace, taken: (name: string) => boolean): PluginSlash[] {
  const seen = new Set<string>();
  return livePlugins(s).flatMap((p) =>
    (p.manifest.contributes?.slashCommands ?? [])
      .filter((c) => placed(c.where, place) && !taken(c.name) && !seen.has(c.name) && (seen.add(c.name), true))
      .map((command) => ({ plugin: p.manifest.id, name: p.manifest.name, command })),
  );
}
