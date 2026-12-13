// The installed plugins as this window knows them: the list from the main
// process, each running plugin's surfaces (the A2UI components and data its
// logic last rendered for a page or a deck widget), the badges it put on
// thread rows, and the last thing it logged. It keeps its own state beside
// the app's store, as plugins/_lib/userPlugins.ts does.
import { useSyncExternalStore } from "react";

import type { InstalledPlugin, PluginSetting, ThreadBadge } from "../../../shared/plugins.ts";

/** A page's or deck widget's surface: `<plugin>/<id>`. */
export type SurfaceKey = `${string}/${string}`;
export const surfaceKey = (plugin: string, id: string): SurfaceKey => `${plugin}/${id}`;

export type PluginSurface = {
  /** Every component the logic has rendered, by id; a render upserts. */
  components: Record<string, Record<string, unknown>>;
  /** Bumped by every render, so a mounted surface sends the new ones. */
  version: number;
  data: Record<string, unknown>;
  /** Bumped when the logic writes the data. */
  dataVersion: number;
};

export type PluginsState = {
  /** Null until the main process has answered. */
  installed: InstalledPlugin[] | null;
  surfaces: Readonly<Record<SurfaceKey, PluginSurface>>;
  /** By plugin, then thread. */
  badges: Readonly<Record<string, Readonly<Record<string, ThreadBadge>>>>;
  /** Why a plugin's logic stopped or what it last logged as an error, by plugin. */
  errors: Readonly<Record<string, string>>;
  /** The data URL of each image a surface or badge named, by `<plugin>/<path>`. */
  assets: Readonly<Record<string, string | null>>;
  /** The count a page shows on its sidebar row, by surface. */
  /** By page, and by page under a space (`marksKey`). */
  counts: Readonly<Record<string, number>>;
  /** The marks a page shows on its row under one space (the trackers it covers there), by `<surface>@<space dir>`. */
  marks: Readonly<Record<string, readonly PageMark[]>>;
  /** By plugin, then card id: where each card a plugin shows sits. */
  cards: Readonly<Record<string, Readonly<Record<string, CardTarget>>>>;
  /** By plugin: how many times its frame was started over; a new one is a new frame (watchdog.ts). */
  generations: Readonly<Record<string, number>>;
  /** By plugin: why the watchdog gave up restarting it. Settings > Plugins offers Restart. */
  stalled: Readonly<Record<string, string>>;
};

/** A mark on a page's sidebar row: an image in the plugin's folder, its name and colour. */
export type PageMark = { image: string; name?: string; color?: string };

/** Where a page's marks under [space] are kept. */
export const marksKey = (key: SurfaceKey, space: string) => `${key}@${space}`;

/** A composer a plugin's card sits above: `teammate:<id>` or `thread:<id>`. */
export type CardTarget = `${"teammate" | "thread"}:${string}`;

/** A card's surface id within its plugin. */
export const cardSurface = (id: string) => `card-${id}`;

let state: PluginsState = { installed: null, surfaces: {}, badges: {}, errors: {}, assets: {}, counts: {}, marks: {}, cards: {}, generations: {}, stalled: {} };
const listeners = new Set<() => void>();

export function putPlugins(patch: Partial<PluginsState>): void {
  state = { ...state, ...patch };
  for (const listener of listeners) listener();
}

export const pluginsState = () => state;

export function usePlugins<T>(pick: (s: PluginsState) => T): T {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => pick(state),
  );
}

export function subscribePlugins(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** The plugins that are on. */
export const running = (s: PluginsState): InstalledPlugin[] => (s.installed ?? []).filter((p) => p.enabled);

export async function loadPlugins(): Promise<void> {
  const installed = await window.commandslate.plugins();
  // A plugin turned off or removed takes its surfaces, badges and cards with it.
  const on = new Set(installed.filter((p) => p.enabled).map((p) => p.manifest.id));
  const keep = <T,>(record: Readonly<Record<string, T>>, idOf: (key: string) => string) =>
    Object.fromEntries(Object.entries(record).filter(([key]) => on.has(idOf(key))));
  putPlugins({
    installed,
    surfaces: keep(state.surfaces, (k) => k.split("/")[0]!) as PluginsState["surfaces"],
    badges: keep(state.badges, (k) => k),
    cards: keep(state.cards, (k) => k),
    errors: keep(state.errors, (k) => k),
    stalled: keep(state.stalled, (k) => k),
  });
}

export function emptySurface(): PluginSurface {
  return { components: {}, version: 0, data: {}, dataVersion: 0 };
}

/**
 * The data model of each surface on screen as the operator has it now, by
 * key: ahead of the `data` events, which are gathered. A dialog reads its
 * answer from here.
 */
export const liveData = new Map<SurfaceKey, () => Record<string, unknown>>();

/** A surface's data as the operator has it, else as the plugin last wrote it. */
export const dataOf = (key: SurfaceKey): Record<string, unknown> => liveData.get(key)?.() ?? state.surfaces[key]?.data ?? {};

/** A surface is gone with what it held: a dialog's, once it closes. */
export function dropSurface(key: SurfaceKey): void {
  if (!(key in state.surfaces)) return;
  const { [key]: _gone, ...surfaces } = state.surfaces;
  putPlugins({ surfaces });
}

/** [patch] onto a surface, made if it is new. */
export function putSurface(key: SurfaceKey, patch: (was: PluginSurface) => PluginSurface): void {
  putPlugins({ surfaces: { ...state.surfaces, [key]: patch(state.surfaces[key] ?? emptySurface()) } });
}

/** The value at a JSON pointer's [path] set on a copy of [root]; "/" replaces the whole. */
export function setAtPath(root: Record<string, unknown>, path: string, value: unknown): Record<string, unknown> {
  if (path === "/" || path === "") return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
  const parts = path.replace(/^\//, "").split("/").map((p) => p.replace(/~1/g, "/").replace(/~0/g, "~"));
  const copy: Record<string, unknown> = { ...root };
  let at: Record<string, unknown> = copy;
  for (let i = 0; i < parts.length - 1; i++) {
    const next = at[parts[i]!];
    const child = next && typeof next === "object" ? (Array.isArray(next) ? [...next] : { ...next }) : {};
    at[parts[i]!] = child;
    at = child as Record<string, unknown>;
  }
  at[parts[parts.length - 1]!] = value;
  return copy;
}

/** A plugin's settings with their defaults; secret ones are never here. */
export async function settingsOf(plugin: InstalledPlugin): Promise<Record<string, unknown>> {
  const specs: PluginSetting[] = plugin.manifest.contributes?.settings ?? [];
  const answer = await window.commandslate.pluginHost(plugin.manifest.id, { op: "storageGet", key: "__settings" });
  const saved = answer.ok && answer.value && typeof answer.value === "object" ? (answer.value as Record<string, unknown>) : {};
  return Object.fromEntries(specs.filter((s) => s.type !== "secret").map((s) => [s.key, saved[s.key] ?? s.default ?? (s.type === "boolean" ? false : "")]));
}

/** The data URL of [path] in [plugin]'s folder, read on first use; a `data:` or https URL is itself. Null until read. */
export function useAsset(plugin: string, path: string | undefined | null): string | null {
  const key = path ? `${plugin}/${path}` : "";
  const url = usePlugins((s) => (key ? (s.assets[key] ?? null) : null));
  if (!path) return null;
  if (/^(data:image\/|https:\/\/)/.test(path)) return path;
  if (!(key in state.assets)) queueMicrotask(() => loadAsset(plugin, path));
  return url;
}

/** Reads an image in a plugin's folder once, for a surface or a badge. */
export function loadAsset(plugin: string, path: string): void {
  const key = `${plugin}/${path}`;
  if (key in state.assets) return;
  putPlugins({ assets: { ...state.assets, [key]: null } });
  void window.commandslate.pluginHost(plugin, { op: "file", path, as: "dataUrl" }).then((answer) => {
    if (answer.ok && typeof answer.value === "string") putPlugins({ assets: { ...state.assets, [key]: answer.value } });
  });
}
