// How the app looks beyond settings.json, from the engine's `looks`: the
// themes and backdrops an agent or the operator saved, the backdrop chosen,
// and an agent's request to switch theme. The main window carries out a
// switch an agent asked for, and a pinned theme whose file went falling back
// to Default.
import { useEffect, useSyncExternalStore } from "react";

import { ask, getState, HOST_WINDOW, loadSettings, setSetting, useStore } from "../store.ts";
import { SCENE_LOOKS, savedBackdrops, shownLook, type Look, type SavedBackdrop } from "./backdrops.ts";
import { CUSTOM_THEME_PREFIX, customThemes, installCustomThemes, type CustomTheme } from "./customThemes.ts";
import { pinnedTheme, SCENE_THEMES, THEMES } from "./theme.ts";

/**
 * [backdrop] is the operator's choice: a saved id, "off", or null to follow
 * the theme's own. [read] is whether the engine has answered once.
 */
export type Looks = { themes: CustomTheme[]; backdrop: string | null; backdrops: SavedBackdrop[]; read: boolean };

let looks: Looks = { themes: [], backdrop: null, backdrops: [], read: false };
const listeners = new Set<() => void>();

function publish(next: Looks): void {
  looks = next;
  for (const listener of listeners) listener();
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

/** The saved themes and backdrops, as last read, outside React. */
export const lookState = (): Looks => looks;

/** The saved themes and backdrops, as last read. */
export function useLooks(): Looks {
  return useSyncExternalStore(subscribe, () => looks);
}

/** The look behind the app now, from the choice, the saved backdrops and the pinned theme's own. */
export function useShownLook(): Look | null {
  const { backdrop, backdrops, themes } = useLooks();
  const themeId = useStore((s) => s.settings.themeId);
  const pinned = pinnedTheme({ themeId }, themes);
  const themeLook = pinned ? (SCENE_LOOKS[pinned] ?? themes.find((t) => t.key === pinned)?.backdrop ?? null) : null;
  return shownLook(backdrop, backdrops, themeLook);
}

const able = () => getState().status?.capabilities?.includes("look1") ?? false;

export async function pickTheme(key: string | null): Promise<void> {
  await setSetting("themeId", key);
}

type BackdropAsk = { type: "setBackdrop"; backdropId: string | null } | { type: "removeBackdrop"; backdropId: string } | { type: "importBackdrop"; path: string };

async function changeBackdrops(request: BackdropAsk): Promise<void> {
  if (!able()) return;
  const reply = await ask(request, "looks");
  publish({ ...looks, backdrop: reply.backdrop, backdrops: savedBackdrops(reply.backdrops) });
}

/** Shows a saved backdrop, "off" for none, or null for the theme's own. */
export const pickBackdrop = (id: string | null) => changeBackdrops({ type: "setBackdrop", backdropId: id });

/** Deletes a saved backdrop and its files. */
export const removeBackdrop = (id: string) => changeBackdrops({ type: "removeBackdrop", backdropId: id });

/** Copies an image, video or HTML page on disk in as a backdrop and shows it. */
export const importBackdrop = (path: string) => changeBackdrops({ type: "importBackdrop", path });

/** Whether the engine saves themes for a client (`saveTheme`, `removeTheme`). */
export const canWriteThemes = () => getState().status?.capabilities?.includes("look2") ?? false;

/** The engine's looks reply taken in: the themes on the document, and published. */
function takeLooks(reply: { themes: unknown; backdrop: string | null; backdrops: unknown }): CustomTheme[] {
  const themes = customThemes(reply.themes as Parameters<typeof customThemes>[0]);
  installCustomThemes(themes);
  publish({ themes, backdrop: reply.backdrop, backdrops: savedBackdrops(reply.backdrops as Parameters<typeof savedBackdrops>[0]), read: true });
  return themes;
}

/**
 * Saves [theme] (theme_save's JSON) through the engine, with the image at
 * [wallpaperPath] as its own wallpaper when given, and wears it when [apply].
 * Throws the engine's reasons when it is refused.
 */
export async function saveTheme(theme: Record<string, unknown>, options: { wallpaperPath?: string; apply?: boolean } = {}): Promise<string> {
  if (!canWriteThemes()) throw new Error("this engine cannot save themes; update CommandSlate");
  const reply = await ask({ type: "saveTheme", theme, ...(options.wallpaperPath ? { wallpaperPath: options.wallpaperPath } : {}) }, "looks");
  const themes = takeLooks(reply);
  const key = `${CUSTOM_THEME_PREFIX}${String(theme.id)}`;
  if (!themes.some((t) => t.key === key)) throw new Error("the theme was saved but the app could not read it back");
  if (options.apply) await pickTheme(key);
  return key;
}

/** Deletes saved theme [id]; one being worn goes back to Default. */
export async function removeTheme(id: string): Promise<void> {
  if (!canWriteThemes()) throw new Error("this engine cannot delete themes; update CommandSlate");
  const reply = await ask({ type: "removeTheme", themeId: id }, "looks");
  takeLooks(reply);
  if (getState().settings.themeId === `${CUSTOM_THEME_PREFIX}${id}`) await pickTheme(null);
}

const known = (key: string, themes: CustomTheme[]) => [...THEMES, ...SCENE_THEMES, ...themes].some((t) => t.key === key);

async function refresh(): Promise<void> {
  if (!able()) return;
  // Only the workspace window takes a theme an agent applied; a tab or popped window follows it from settings.
  const main = HOST_WINDOW;
  const reply = await ask({ type: "looks", takeApply: main }, "looks");
  const themes = customThemes(reply.themes);
  installCustomThemes(themes);
  publish({ themes, backdrop: reply.backdrop, backdrops: savedBackdrops(reply.backdrops), read: true });
  if (!main) return;
  const pinned = getState().settings.themeId;
  const gone = typeof pinned === "string" && pinned.startsWith(CUSTOM_THEME_PREFIX) && !themes.some((t) => t.key === pinned);
  // An unknown key is dropped; a null key asks for Default.
  const asked = reply.apply ? (reply.apply.key ?? null) : undefined;
  const apply = asked !== undefined && (asked === null || known(asked, themes)) ? { key: asked } : null;
  if (!gone && !apply) return;
  // Another window may have moved the theme since this one last read it, so the change is weighed against a fresh read.
  await loadSettings();
  const fresh = getState().settings.themeId;
  if (typeof fresh === "string" && fresh.startsWith(CUSTOM_THEME_PREFIX) && !themes.some((t) => t.key === fresh)) await setSetting("themeId", null);
  if (apply) await pickTheme(apply.key);
}

/** How often the themes and backdrops folders are reread: the stand-in for watching them. */
const POLL_MS = 2000;

/** Keeps the saved themes on the document and carries out the folder's requests, while the engine has `look1`. */
export function useLooksSync(): void {
  const on = useStore((s) => s.status?.state === "ready" && (s.status.capabilities?.includes("look1") ?? false));
  useEffect(() => {
    if (!on) return;
    let busy = false;
    const tick = () => {
      if (busy) return;
      busy = true;
      refresh()
        .catch(() => undefined)
        .finally(() => (busy = false));
    };
    tick();
    const timer = setInterval(tick, POLL_MS);
    window.addEventListener("focus", tick);
    return () => {
      clearInterval(timer);
      window.removeEventListener("focus", tick);
    };
  }, [on]);
}
