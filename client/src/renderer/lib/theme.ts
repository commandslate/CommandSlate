// The deck the window wears, from the settings: a
// pinned theme owns its brightness, Default follows Dark mode, and Color
// vision recolours whichever is on (tokens.css carries each theme's
// `data-vision` values).
import { useStore } from "../store.ts";
import { useLooks, useShownLook } from "./looks.ts";
import { settingOf } from "./settings.ts";

/** In roster order, each with whether it is dark. */
export const THEMES = [
  { key: "light", dark: false },
  { key: "carbon", dark: true },
  { key: "slate", dark: true },
  { key: "netrunner", dark: true },
  { key: "mercury-dark", dark: true },
  { key: "slate-light", dark: false },
  { key: "netrunner-light", dark: false },
  { key: "mercury-light", dark: false },
  { key: "forest", dark: true },
  { key: "forest-light", dark: false },
  { key: "ember", dark: true },
  { key: "ember-light", dark: false },
  { key: "rose", dark: true },
  { key: "rose-light", dark: false },
  { key: "iris", dark: true },
  { key: "iris-light", dark: false },
] as const;

/**
 * The built-in themes as the picker shows them: each one theme with a light
 * side and a dark one. Default's sides are Light and Carbon, and it is worn
 * with no theme pinned, so it follows Dark mode and a backdrop's own brightness.
 */
export const THEME_PAIRS = [
  { key: "default", light: "light", dark: "carbon" },
  { key: "slate", light: "slate-light", dark: "slate" },
  { key: "netrunner", light: "netrunner-light", dark: "netrunner" },
  { key: "mercury", light: "mercury-light", dark: "mercury-dark" },
  { key: "forest", light: "forest-light", dark: "forest" },
  { key: "ember", light: "ember-light", dark: "ember" },
  { key: "rose", light: "rose-light", dark: "rose" },
  { key: "iris", light: "iris-light", dark: "iris" },
] as const;
export type ThemePair = (typeof THEME_PAIRS)[number];
export type ThemeSide = "light" | "dark";

/** The built-in theme [stored] asks for, a backdrop aside: the pinned one, else Default's side for Dark mode. */
export function wornBuiltIn(stored: Record<string, unknown>, saved: readonly Wearable[] = []): string {
  return pinnedTheme(stored, saved) ?? (defaultIsDark(stored) ? "carbon" : "light");
}

/** The pair [theme] is a side of, and which; null for a scene or a saved theme, which have the one side. */
export function sideOf(theme: string): { pair: ThemePair; side: ThemeSide } | null {
  for (const pair of THEME_PAIRS) {
    if (pair.light === theme) return { pair, side: "light" };
    if (pair.dark === theme) return { pair, side: "dark" };
  }
  return null;
}

/** The scene themes, in the picker's order: decks first cut for the retired ASCII scenes, kept under their keys so a pinned one stays on. */
export const SCENE_THEMES = [
  { key: "scene-aquarium", dark: true },
  { key: "scene-lagoon", dark: false },
  { key: "scene-starfield", dark: true },
  { key: "scene-vinyl", dark: true },
  { key: "scene-night-shift", dark: true },
  { key: "scene-cloud-sea", dark: false },
] as const;

/** In its order. */
export const VISIONS = ["standard", "deuteranomaly", "protanomaly", "deuteranopia", "protanopia"] as const;
export type Vision = (typeof VISIONS)[number];

/** [theme] is a built-in key or a saved theme's `custom.<id>`. */
export type Deck = { theme: string; dark: boolean; vision: Vision };

type Wearable = { readonly key: string; readonly dark: boolean };

/** A stored theme id the roster has (the built-ins, the scenes and [saved]), else null (Default). */
export function pinnedTheme(stored: Record<string, unknown>, saved: readonly Wearable[] = []): string | null {
  const id = stored.themeId;
  return [...THEMES, ...SCENE_THEMES, ...saved].find((t) => t.key === id)?.key ?? null;
}

/** A theme since dropped from the roster reads as Default in dark. */
const RETIRED_DARK_THEME_IDS: readonly unknown[] = ["mars"];

/** Whether Default wears its dark deck: anything but "light" is dark, and a retired dark theme is dark whatever the mode. */
export function defaultIsDark(stored: Record<string, unknown>): boolean {
  return RETIRED_DARK_THEME_IDS.includes(stored.themeId) || settingOf(stored, "themeMode") !== "light";
}

/** Whether [stored] still names a retired theme, which the Dark mode switch clears as it sets the mode. */
export function holdsRetiredTheme(stored: Record<string, unknown>): boolean {
  return RETIRED_DARK_THEME_IDS.includes(stored.themeId);
}

/**
 * The deck [stored] asks for: a pinned theme, else Default in Dark mode's
 * light or dark. Over a [backdrop] that says whether it reads dark, Default
 * takes its light or dark instead, so a night scene darkens the whole app.
 */
export function deckOf(stored: Record<string, unknown>, saved: readonly Wearable[] = [], backdrop: { dark: boolean | null } | null = null): Deck {
  const key = pinnedTheme(stored, saved);
  const pinned = [...THEMES, ...SCENE_THEMES, ...saved].find((t) => t.key === key);
  const dark = backdrop?.dark ?? defaultIsDark(stored);
  const theme = pinned ?? (dark ? THEMES[1] : THEMES[0]);
  const vision = VISIONS.find((v) => v === stored.colorVision) ?? "standard";
  return { theme: theme.key, dark: theme.dark, vision };
}

/** The deck the window wears; rereads when a setting it follows, the saved themes or the backdrop change. */
export function useDeck(): Deck {
  const themeId = useStore((s) => s.settings.themeId);
  const themeMode = useStore((s) => s.settings.themeMode);
  const colorVision = useStore((s) => s.settings.colorVision);
  const { themes } = useLooks();
  const look = useShownLook();
  return deckOf({ themeId, themeMode, colorVision }, themes, look);
}
