// The themes an agent saved for the operator (`<data root>/themes`, read
// through the engine's `looks`): the roles laid over their base, each held
// to WCAG AA, then derived into a deck, with any single deck colour, the
// frame, the corners and the fonts it sets laid over that. Each is a
// `[data-theme="custom.<id>"]` stylesheet, so it is worn like a built-in; a
// backdrop it carries shows behind it (lib/looks.ts `useShownLook`).
import { parseLook, type Look } from "./backdrops.ts";
import { legible, luminance, NON_TEXT_CONTRAST, parseColour, type Rgba } from "./colour.ts";
import { builtInTokens, deckCss, type DeckExtras, type SemanticTokens } from "./deck.ts";

/** A custom theme can never shadow a built-in. */
export const CUSTOM_THEME_PREFIX = "custom.";

const ROLES = [
  "background",
  "surface",
  "surfaceVariant",
  "primary",
  "onPrimary",
  "secondary",
  "onSecondary",
  "accent",
  "textPrimary",
  "textSecondary",
  "textMuted",
  "border",
  "success",
  "warning",
  "error",
] as const;
type Role = (typeof ROLES)[number];

const BASE_KEYS = ["light", "carbon", "slate", "netrunner", "mercury-dark"];
const FIELDS = new Set(["id", "name", "dark", "basedOn", "tokens", "description", "colors", "frame", "backdrop", "radius", "font"]);
const ID = /^[a-z0-9][a-z0-9-]{0,39}$/;

export type CustomTheme = { key: string; name: string; dark: boolean; tokens: SemanticTokens; extras: DeckExtras; backdrop: Look | null };

const obj = (v: unknown): Record<string, unknown> | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null);

/** `parseHexColor`, which takes hex alone. */
const hex = (value: unknown): Rgba | null => (typeof value === "string" && /^#?[0-9a-f]+$/i.test(value.trim()) ? parseColour(value) : null);

/** A font-family list the engine let through, or nothing. */
const fontList = (v: unknown): string | undefined => (typeof v === "string" && v.trim() !== "" && v.length <= 200 && !/[;{}<>\\]/.test(v) ? v : undefined);

type Parsed = { id: string; name: string; dark: boolean; basedOn: string | null; roles: Partial<Record<Role, Rgba>>; extras: DeckExtras; backdrop: Look | null };

/** `CustomThemeSpec.parse`; null for a file it would refuse, which the app leaves out. `plugin` is the engine's note of the installed plugin it came with, not the theme's own. */
function parse(withPlugin: Record<string, unknown>): Parsed | null {
  const { plugin, ...json } = withPlugin;
  if (Object.keys(json).some((k) => !FIELDS.has(k))) return null;
  const { id, name, dark, basedOn, tokens } = json;
  if (typeof id !== "string" || !ID.test(id)) return null;
  if (typeof name !== "string" || name.trim() === "" || name.length > 40) return null;
  if (typeof dark !== "boolean") return null;
  if (basedOn != null && (typeof basedOn !== "string" || !BASE_KEYS.includes(basedOn))) return null;
  if (tokens != null && !obj(tokens)) return null;
  const roles: Partial<Record<Role, Rgba>> = {};
  for (const [role, value] of Object.entries(obj(tokens) ?? {})) {
    if (!(ROLES as readonly string[]).includes(role)) return null;
    const colour = hex(value);
    if (!colour) return null;
    roles[role as Role] = colour;
  }
  // The rest is read leniently: what does not parse is left at the deck's own.
  const extras: DeckExtras = {};
  const colors = Object.entries(obj(json.colors) ?? {}).flatMap(([k, v]) => {
    const c = hex(v);
    return c ? [[k, c] as const] : [];
  });
  if (colors.length > 0) extras.colors = Object.fromEntries(colors);
  // The frame is written into a stylesheet, so nothing that could end its rule gets in.
  if (typeof json.frame === "string" && json.frame.trim() !== "" && json.frame.length <= 4000 && !/[;{}<>\\]/.test(json.frame)) extras.frame = json.frame;
  if (typeof json.radius === "number" && json.radius >= 0 && json.radius <= 2) extras.radius = json.radius;
  const font = obj(json.font);
  if (font) extras.font = { ui: fontList(font.ui), mono: fontList(font.mono) };
  return { id, name: name.trim(), dark, basedOn: (basedOn as string | undefined) ?? null, roles, extras, backdrop: parseLook(json.backdrop, typeof plugin === "string" ? plugin : undefined) };
}

/** Each role short of AA on the theme's own surfaces nudged until it clears; a passing role is kept. */
function heldToAa(t: SemanticTokens): SemanticTokens {
  const dark = t.dark;
  const surfaces = [t.background, t.surface, t.surfaceVariant];
  const text = (c: Rgba) => legible(c, surfaces, dark);
  const fill = (c: Rgba) => legible(c, surfaces, dark, NON_TEXT_CONTRAST);
  const primary = fill(t.primary);
  const secondary = fill(t.secondary);
  const ink = (c: Rgba, on: Rgba) => legible(c, [on], luminance(on) < 0.5);
  return {
    ...t,
    textPrimary: text(t.textPrimary),
    textSecondary: text(t.textSecondary),
    textMuted: text(t.textMuted),
    accent: fill(t.accent),
    primary,
    secondary,
    onPrimary: ink(t.onPrimary, primary),
    onSecondary: ink(t.onSecondary, secondary),
    success: fill(t.success),
    warning: fill(t.warning),
    error: fill(t.error),
  };
}

/** The saved themes the app would offer, in the engine's file order. */
export function customThemes(saved: readonly Record<string, unknown>[]): CustomTheme[] {
  const out: CustomTheme[] = [];
  for (const json of saved) {
    const theme = parse(json);
    if (!theme) continue;
    const base = (theme.basedOn ? builtInTokens(theme.basedOn) : null) ?? builtInTokens(theme.dark ? "carbon" : "light")!;
    const merged: SemanticTokens = { ...base, ...theme.roles, dark: theme.dark };
    out.push({ key: `${CUSTOM_THEME_PREFIX}${theme.id}`, name: theme.name, dark: theme.dark, tokens: heldToAa(merged), extras: theme.extras, backdrop: theme.backdrop });
  }
  return out;
}

const STYLE_ID = "cs-custom-themes";

/** Puts [themes]' decks on the document, replacing the last set. */
export function installCustomThemes(themes: readonly CustomTheme[]): void {
  let style = document.getElementById(STYLE_ID) as HTMLStyleElement | null;
  if (!style) {
    style = document.createElement("style");
    style.id = STYLE_ID;
    document.head.append(style);
  }
  const text = themes.map((t) => `/* ${t.key} */\n${deckCss(t.key, t.tokens, t.extras)}`).join("\n");
  if (style.textContent !== text) style.textContent = text;
}
