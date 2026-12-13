// A deck worked out from its fifteen colour roles: the `--cs-*` values, the terminal's palette and the window's frame. The
// built-in decks come from the theme table (styles/tokens/themes.ts); this draws the ones made at runtime, with the same
// token list (styles/tokens/names.ts).
import { DECK_TOKENS, VISION_KEYS, type ColourToken, type TerminalToken } from "../styles/tokens/names.ts";
import {
  alphaBlend,
  argb,
  bestInk,
  BLACK,
  contrast,
  fromHsl,
  legible,
  lerp,
  lightnessOf,
  luminance,
  NON_TEXT_CONTRAST,
  TEXT_CONTRAST,
  toCss,
  toHsl,
  WHITE,
  withAlpha,
  withLightness,
  type Rgba,
} from "./colour.ts";
import type { Vision } from "./theme.ts";

/** The roles a theme is authored in. */
export type SemanticTokens = {
  background: Rgba;
  surface: Rgba;
  surfaceVariant: Rgba;
  primary: Rgba;
  onPrimary: Rgba;
  secondary: Rgba;
  onSecondary: Rgba;
  accent: Rgba;
  textPrimary: Rgba;
  textSecondary: Rgba;
  textMuted: Rgba;
  border: Rgba;
  success: Rgba;
  warning: Rgba;
  error: Rgba;
  dark: boolean;
};

type Role = Exclude<keyof SemanticTokens, "dark">;

const roles = (dark: boolean, hex: Record<Role, number>): SemanticTokens => {
  const out = { dark } as SemanticTokens;
  for (const [role, value] of Object.entries(hex)) out[role as Role] = argb(value);
  return out;
};

/** The built-in decks' roles as authored. */
const AUTHORED: Record<string, SemanticTokens> = {
  light: roles(false, {
    background: 0xfff4f5f6,
    surface: 0xffffffff,
    surfaceVariant: 0xffebedef,
    primary: 0xff34496e,
    onPrimary: 0xffffffff,
    secondary: 0xff3e84f4,
    onSecondary: 0xff071b38,
    accent: 0xff4a6491,
    textPrimary: 0xff16191d,
    textSecondary: 0xff474c53,
    textMuted: 0xff575c63,
    border: 0x240b0d10,
    success: 0xff33976c,
    warning: 0xffb77d0c,
    error: 0xfff14c51,
  }),
  carbon: roles(true, {
    background: 0xff0c0d0e,
    surface: 0xff151719,
    surfaceVariant: 0xff1f2225,
    primary: 0xff8c939a,
    onPrimary: 0xff0c0d0e,
    secondary: 0xff5c7ea0,
    onSecondary: 0xff080c10,
    accent: 0xffb9c2cb,
    textPrimary: 0xffeceef0,
    textSecondary: 0xffb4babf,
    textMuted: 0xff8a9096,
    border: 0xff696c6f,
    success: 0xff4fa574,
    warning: 0xffc9962f,
    error: 0xffe05a4f,
  }),
  slate: roles(true, {
    background: 0xff121416,
    surface: 0xff1a1d20,
    surfaceVariant: 0xff23272b,
    primary: 0xff8aa4b4,
    onPrimary: 0xff0b1014,
    secondary: 0xff5e9c96,
    onSecondary: 0xff061210,
    accent: 0xffa3b8c6,
    textPrimary: 0xffe7e9eb,
    textSecondary: 0xffb6bbc0,
    textMuted: 0xff8d9399,
    border: 0xff6f7479,
    success: 0xff55a97f,
    warning: 0xffcca244,
    error: 0xffe06a61,
  }),
  netrunner: roles(true, {
    background: 0xff0b0a12,
    surface: 0xff13111d,
    surfaceVariant: 0xff1c1929,
    primary: 0xffff2e97,
    onPrimary: 0xff14020c,
    secondary: 0xffb967ff,
    onSecondary: 0xff12051f,
    accent: 0xff2de2e6,
    textPrimary: 0xffede7f6,
    textSecondary: 0xffb9afcc,
    textMuted: 0xff8a80a0,
    border: 0xff6e6585,
    success: 0xff3ddc97,
    warning: 0xffffc857,
    error: 0xffff4d6d,
  }),
  "mercury-dark": roles(true, {
    background: 0xff0e1013,
    surface: 0xff171a1e,
    surfaceVariant: 0xff212529,
    primary: 0xff8fb0d2,
    onPrimary: 0xff0a1016,
    secondary: 0xff5fa6ae,
    onSecondary: 0xff061315,
    accent: 0xffa8c3de,
    textPrimary: 0xffe9ecef,
    textSecondary: 0xffb6bdc4,
    textMuted: 0xff8c949c,
    border: 0xff6c7278,
    success: 0xff57a97e,
    warning: 0xffc9a03c,
    error: 0xffdf6a60,
  }),
};

function deepened(t: SemanticTokens): SemanticTokens {
  const deepen = (c: Rgba) => lerp(c, BLACK, 0.35);
  return { ...t, background: deepen(t.background), surface: deepen(t.surface), surfaceVariant: deepen(t.surfaceVariant) };
}

/** A built-in deck's tokens, deepened when dark; null for a key it does not hold. */
export function builtInTokens(key: string): SemanticTokens | null {
  const t = AUTHORED[key];
  if (!t) return null;
  return t.dark ? deepened(t) : t;
}

type Status = { fill: Rgba; text: Rgba; onFill: Rgba; subtle: Rgba };

/** The fields a deck's CSS and its frame are written from. */
type DeckColors = {
  bg: Rgba;
  bgDeep: Rgba;
  bgAlt: Rgba;
  surface: Rgba;
  surfaceRaised: Rgba;
  surfaceOverlay: Rgba;
  inputBg: Rgba;
  border: Rgba;
  borderStrong: Rgba;
  textPrimary: Rgba;
  textSecondary: Rgba;
  textTertiary: Rgba;
  textDisabled: Rgba;
  accent: Rgba;
  accentText: Rgba;
  accentSolid: Rgba;
  onAccent: Rgba;
  accentSubtle: Rgba;
  focusRing: Rgba;
  hover: Rgba;
  hoverStrong: Rgba;
  hoverWash: Rgba;
  selectedBg: Rgba;
  onSelected: Rgba;
  onSelectedMuted: Rgba;
  textSelection: Rgba;
  pressed: Rgba;
  disabledBg: Rgba;
  scrim: Rgba;
  scrollbarThumb: Rgba;
  scrollbarThumbHover: Rgba;
  stateWorking: Rgba;
  stateWaiting: Rgba;
  stateDone: Rgba;
  stateError: Rgba;
  stateIdle: Rgba;
  success: Status;
  warning: Status;
  danger: Status;
  info: Status;
};

/** The two inks an on-fill colour is picked from. */
const INKS = [argb(0xff11131a), argb(0xfff7f7fb)];

/** A selected row is a light wash, so muted text still reads on it; an accent chip keeps the stronger [subtle]. */
const QUIET = {
  dark: { hover: 0.07, hoverStrong: 0.11, selected: 0.16, subtle: 0.24, pressed: 0.2 },
  light: { hover: 0.05, hoverStrong: 0.08, selected: 0.11, subtle: 0.16, pressed: 0.14 },
};

/** The roles resolved to colours, with the quiet washes. */
function toCsColors(t: SemanticTokens): DeckColors {
  const dark = t.dark;
  const onBg = t.textPrimary;
  const w = dark ? QUIET.dark : QUIET.light;
  const deep = dark ? lerp(t.background, BLACK, 0.18) : lerp(t.background, t.textPrimary, 0.04);
  const alt = dark ? lerp(t.background, t.surface, 0.42) : lerp(t.background, t.textPrimary, 0.025);
  const input = dark ? lerp(t.background, t.surface, 0.68) : t.surface;
  const overlay = dark ? lerp(t.surfaceVariant, t.textPrimary, 0.04) : t.surface;
  const hover = withAlpha(onBg, w.hover);
  const hoverStrong = withAlpha(onBg, w.hoverStrong);
  const selected = withAlpha(t.accent, w.selected);
  const textSelection = withAlpha(t.accent, dark ? 0.45 : 0.32);
  const subtleAlpha = dark ? 0.18 : 0.14;
  const decks = [t.background, deep, alt, t.surface, t.surfaceVariant, overlay, input];
  const washed = (washes: Rgba[]) => [...decks, ...washes.flatMap((wash) => [t.background, t.surface, t.surfaceVariant].map((deck) => alphaBlend(wash, deck)))];
  const rows = washed([hover, hoverStrong]);
  const selectedRows = washed([hover, hoverStrong, selected]);
  const text = (c: Rgba, on: Rgba[]) => legible(c, on, dark);
  const mark = (c: Rgba) => legible(c, decks, dark, NON_TEXT_CONTRAST);
  const status = (base: Rgba, ink?: Rgba): Status => {
    const fill = mark(base);
    const subtle = withAlpha(base, subtleAlpha);
    return {
      fill,
      text: text(base, washed([hover, hoverStrong, subtle])),
      onFill: ink && contrast(ink, fill) >= TEXT_CONTRAST ? ink : bestInk(fill, INKS),
      subtle,
    };
  };
  const primaryText = text(t.textPrimary, washed([hover, hoverStrong, selected, textSelection]));
  const tertiary = text(t.textMuted, selectedRows);
  const linkBase = dark ? t.accent : t.primary;
  return {
    bg: t.background,
    bgDeep: deep,
    bgAlt: alt,
    surface: t.surface,
    surfaceRaised: t.surfaceVariant,
    surfaceOverlay: overlay,
    inputBg: input,
    border: withAlpha(t.border, 0.17),
    borderStrong: withAlpha(t.border, 0.3),
    textPrimary: primaryText,
    textSecondary: text(t.textSecondary, selectedRows),
    textTertiary: tertiary,
    textDisabled: lerp(t.textMuted, t.background, 0.42),
    accent: t.accent,
    accentText: text(linkBase, selectedRows),
    accentSolid: t.primary,
    onAccent: contrast(t.onPrimary, t.primary) >= TEXT_CONTRAST ? t.onPrimary : bestInk(t.primary, INKS),
    accentSubtle: withAlpha(t.accent, w.subtle),
    focusRing: t.accent,
    hover,
    hoverStrong,
    hoverWash: withAlpha(WHITE, dark ? 0.13 : 0.16),
    selectedBg: selected,
    onSelected: primaryText,
    onSelectedMuted: text(tertiary, selectedRows),
    textSelection,
    pressed: withAlpha(t.primary, w.pressed),
    disabledBg: withAlpha(onBg, dark ? 0.08 : 0.06),
    scrim: dark ? withAlpha(deep, 0.7) : withAlpha(lerp(t.textPrimary, BLACK, 0.4), 0.5),
    scrollbarThumb: withAlpha(onBg, dark ? 0.16 : 0.22),
    scrollbarThumbHover: mark(lerp(t.border, onBg, 0.42)),
    success: status(t.success),
    warning: status(t.warning),
    danger: status(t.error),
    info: status(t.secondary, t.onSecondary),
    stateWorking: mark(t.warning),
    stateWaiting: mark(t.secondary),
    stateDone: mark(t.success),
    stateError: mark(t.error),
    stateIdle: mark(t.textMuted),
  };
}

type Hues = { success: Rgba; warning: Rgba; error: Rgba; info: Rgba };

const hues = (success: number, warning: number, error: number, info: number): Hues => ({
  success: argb(success),
  warning: argb(warning),
  error: argb(error),
  info: argb(info),
});

/** The status hues each colour-vision setting uses, dark then light. */
const VISION_HUES: Record<Exclude<Vision, "standard">, { dark: Hues; light: Hues }> = {
  deuteranomaly: {
    dark: hues(0xff2fb3d6, 0xfff0c23a, 0xfff0603a, 0xffa98ceb),
    light: hues(0xff00809e, 0xffe0b400, 0xffa82a12, 0xff7655c8),
  },
  protanomaly: {
    dark: hues(0xff2fb3d6, 0xfff2d84a, 0xffff7b3a, 0xffa98ceb),
    light: hues(0xff00809e, 0xffe0c400, 0xffb03a08, 0xff7655c8),
  },
  deuteranopia: {
    dark: hues(0xff4aa3f0, 0xfff0e442, 0xffe8772e, 0xffd08bb4),
    light: hues(0xff00508f, 0xffe6d000, 0xff842e00, 0xffb45a9e),
  },
  protanopia: {
    dark: hues(0xff4aa3f0, 0xfff0e442, 0xffff9030, 0xffd08bb4),
    light: hues(0xff00508f, 0xffe6d800, 0xff8e3400, 0xff8a7cc8),
  },
};

const huesFor = (vision: Vision, dark: boolean): Hues | null => (vision === "standard" ? null : VISION_HUES[vision][dark ? "dark" : "light"]);

/** The status roles and workspace lights re-cut for [vision]. */
function adapt(cs: DeckColors, vision: Vision): DeckColors {
  const dark = luminance(cs.bg) < 0.18;
  const h = huesFor(vision, dark);
  if (!h) return cs;
  const decks = [cs.bg, cs.bgDeep, cs.bgAlt, cs.surface, cs.surfaceRaised, cs.surfaceOverlay, cs.inputBg];
  const subtleAlpha = dark ? 0.18 : 0.14;
  const mark = (c: Rgba) => legible(c, decks, dark, NON_TEXT_CONTRAST);
  // A fill has to carry a readable ink too, so it walks until the better ink reaches AA.
  const inkable = (fill: Rgba): Rgba => {
    let hsl = toHsl(fill);
    for (let i = 0; i < 100; i++) {
      const c = fromHsl(hsl);
      if (contrast(bestInk(c, INKS), c) >= TEXT_CONTRAST) return c;
      hsl = { ...hsl, l: Math.min(1, Math.max(0, hsl.l + (dark ? 0.01 : -0.01))) };
    }
    return fromHsl(hsl);
  };
  const status = (base: Rgba): Status => {
    const fill = inkable(mark(base));
    const subtle = withAlpha(base, subtleAlpha);
    const on = [...decks, ...[cs.hover, cs.hoverStrong, subtle].flatMap((wash) => [cs.bg, cs.surface, cs.surfaceRaised].map((deck) => alphaBlend(wash, deck)))];
    return { fill, text: legible(base, on, dark), onFill: bestInk(fill, INKS), subtle };
  };
  return {
    ...cs,
    success: status(h.success),
    warning: status(h.warning),
    danger: status(h.error),
    info: status(h.info),
    stateWorking: mark(h.warning),
    stateWaiting: mark(h.info),
    stateDone: mark(h.success),
    stateError: mark(h.error),
  };
}

/** The terminal palette, as `--cs-term-*`. */
function terminal(cs: DeckColors, dark: boolean, vision: Vision): Record<TerminalToken, Rgba> {
  // bgDeep reads too close to black, so the well is lifted ~6% lightness.
  const background = withLightness(cs.bgDeep, Math.min(1, Math.max(0, lightnessOf(cs.bgDeep) + 0.06)));
  const ink = (c: Rgba) => legible(c, [background], dark);
  const h = huesFor(vision, dark);
  const step = (c: Rgba) => (dark ? lerp(c, WHITE, 0.28) : lerp(c, BLACK, 0.22));
  const ansi = dark
    ? [
        argb(0xff1c1f24),
        ink(h?.error ?? argb(0xffff6c6b)),
        ink(h?.success ?? argb(0xff98be65)),
        ink(argb(0xffecbe7b)),
        ink(argb(0xff51afef)),
        ink(argb(0xffc678dd)),
        ink(argb(0xff46d9ff)),
        argb(0xffdfdfdf),
        ink(argb(0xff8e96a2)),
        ink(h ? step(h.error) : argb(0xffff8785)),
        ink(h ? step(h.success) : argb(0xffaecf8b)),
        ink(argb(0xfff2d5a0)),
        ink(argb(0xff7cc4f5)),
        ink(argb(0xffd69de8)),
        ink(argb(0xff7be3ff)),
        WHITE,
      ]
    : [
        argb(0xff383a42),
        ink(h?.error ?? argb(0xffe45649)),
        ink(h?.success ?? argb(0xff50a14f)),
        ink(argb(0xff986801)),
        ink(argb(0xff4078f2)),
        ink(argb(0xffa626a4)),
        ink(argb(0xff0184bc)),
        argb(0xfff0f0f0),
        ink(argb(0xff6e747a)),
        ink(h ? step(h.error) : argb(0xffc22f38)),
        ink(h ? step(h.success) : argb(0xff34753f)),
        ink(argb(0xff7a5500)),
        ink(argb(0xff2059c4)),
        ink(argb(0xff841c82)),
        ink(argb(0xff01679a)),
        WHITE,
      ];
  const out: Partial<Record<TerminalToken, Rgba>> = { "term-bg": background, "term-fg": cs.textPrimary, "term-cursor": cs.accent, "term-selection": cs.textSelection };
  ansi.forEach((c, i) => (out[`term-ansi-${i}` as TerminalToken] = c));
  // The sixteen ANSI colours fill the rest; deck.test.ts holds the set to the token list.
  return out as Record<TerminalToken, Rgba>;
}

const deckIsDark = (cs: DeckColors) => luminance(cs.bg) < 0.18;

/** The deck's colours, with no backdrop's glass. */
function colourValues(c: DeckColors): Record<ColourToken, Rgba> {
  const out: Partial<Record<ColourToken, Rgba>> = {
    bg: c.bg,
    "bg-deep": c.bgDeep,
    "bg-alt": c.bgAlt,
    surface: c.surface,
    "surface-raised": c.surfaceRaised,
    "surface-overlay": c.surfaceOverlay,
    "input-bg": c.inputBg,
    border: c.border,
    "border-strong": c.borderStrong,
    "text-primary": c.textPrimary,
    "text-secondary": c.textSecondary,
    "text-tertiary": c.textTertiary,
    "text-disabled": c.textDisabled,
    accent: c.accent,
    "accent-text": c.accentText,
    "accent-solid": c.accentSolid,
    "on-accent": c.onAccent,
    "accent-subtle": c.accentSubtle,
    "focus-ring": c.focusRing,
    hover: c.hover,
    "hover-strong": c.hoverStrong,
    "hover-wash": c.hoverWash,
    "selected-bg": c.selectedBg,
    "on-selected": c.onSelected,
    "on-selected-muted": c.onSelectedMuted,
    "text-selection": c.textSelection,
    pressed: c.pressed,
    "disabled-bg": c.disabledBg,
    scrim: c.scrim,
    "scrollbar-thumb": c.scrollbarThumb,
    "scrollbar-thumb-hover": c.scrollbarThumbHover,
    "state-working": c.stateWorking,
    "state-waiting": c.stateWaiting,
    "state-done": c.stateDone,
    "state-error": c.stateError,
    "state-idle": c.stateIdle,
  };
  for (const [name, s] of [
    ["success", c.success],
    ["warning", c.warning],
    ["danger", c.danger],
    ["info", c.info],
  ] as const) {
    out[`${name}-fill`] = s.fill;
    out[`${name}-text`] = s.text;
    out[`${name}-on-fill`] = s.onFill;
    out[`${name}-subtle`] = s.subtle;
  }
  out["panel-list"] = deckIsDark(c) ? lerp(c.surface, c.surfaceRaised, 0.6) : c.bg;
  out["panel-chat"] = c.surface;
  out["key-fill"] = alphaBlend(withAlpha(WHITE, deckIsDark(c) ? 0.06 : 0.5), c.surfaceRaised);
  // deck.test.ts holds the set to the token list.
  return out as Record<ColourToken, Rgba>;
}

/** The window frame's gradient, written as `--cs-frame`. */
function frame(cs: DeckColors): string {
  const dark = deckIsDark(cs);
  // A grey accent has only lightness to give, so it tints softer and its frame is lifted rather than dimmed.
  const neutral = dark && toHsl(cs.accent).s < 0.25;
  const base = !dark ? cs.bgDeep : neutral ? lerp(cs.surfaceRaised, cs.textPrimary, 0.04) : cs.surfaceRaised;
  const tintScale = neutral ? 0.6 : 1;
  const dim = neutral ? 0 : 0.1;
  const stop = (tint: Rgba, darkAlpha: number, lightAlpha: number) => {
    const c = alphaBlend(withAlpha(tint, dark ? darkAlpha * tintScale : lightAlpha), base);
    return dark ? lerp(c, BLACK, dim) : c;
  };
  const colours = [
    stop(cs.accent, 0.24, 0.14),
    stop(cs.info.fill, 0.12, 0.07),
    stop(cs.accent, 0.04, 0.02),
    stop(cs.info.fill, 0.2, 0.11),
    stop(cs.accentSolid, 0.06, 0.03),
    stop(cs.accentSolid, 0.16, 0.09),
    stop(cs.accent, 0.1, 0.05),
  ];
  const stops = [0, 0.18, 0.36, 0.55, 0.7, 0.86, 1];
  return `linear-gradient(132deg, ${colours.map((c, i) => `${toCss(c)} ${Math.round(stops[i]! * 100)}%`).join(", ")})`;
}

/**
 * What a theme sets beyond its roles: single deck colours by name, the
 * frame's CSS, a corner scale and fonts. A font list is checked by the
 * engine before it is saved; this takes it as it is.
 */
export type DeckExtras = { colors?: Record<string, Rgba>; frame?: string; radius?: number; font?: { ui?: string; mono?: string } };

/** The corner tokens tokens.css sets, which [DeckExtras.radius] scales. */
const RADII: Record<string, number> = { xs: 4, sm: 6, md: 8, lg: 10, xl: 12, xxl: 16, pill: 20 };

/** Who an overridden colour must read against: text at 4.5:1, a mark at 3:1; [ink] when it sits on a fill, so it moves away from the fill's lightness. */
function heldFor(name: string, values: Record<string, Rgba>): { on: Rgba[]; min: number; ink?: boolean } | null {
  const surfaces = [values.bg, values.surface, values["surface-raised"]].filter((c): c is Rgba => !!c);
  // Text is read on the plain surfaces, the thread list, and rows hovered or selected on them.
  const washed = (wash: Rgba | undefined) => (wash ? surfaces.slice(0, 2).map((s) => alphaBlend(wash, s)) : []);
  const rows = [...surfaces, ...(values["panel-list"] ? [alphaBlend(values["panel-list"], values.bg!)] : []), ...washed(values.hover), ...washed(values["hover-strong"]), ...washed(values["selected-bg"])];
  if (["text-primary", "text-secondary", "text-tertiary", "accent-text", "on-selected", "on-selected-muted"].includes(name)) return { on: rows, min: TEXT_CONTRAST };
  if (/^(success|warning|danger|info)-text$/.test(name)) return { on: surfaces, min: TEXT_CONTRAST };
  const fill = /^(success|warning|danger|info)-on-fill$/.test(name) ? values[`${name.split("-")[0]}-fill`] : name === "on-accent" ? values["accent-solid"] : undefined;
  if (fill) return { on: [fill], min: TEXT_CONTRAST, ink: true };
  if (name === "term-fg" || /^term-ansi-([1-9]|1[0-5])$/.test(name)) return values["term-bg"] ? { on: [values["term-bg"]], min: name === "term-fg" ? TEXT_CONTRAST : NON_TEXT_CONTRAST } : null;
  if (/^state-|^(success|warning|danger|info)-fill$|^focus-ring$|^accent$/.test(name)) return { on: surfaces, min: NON_TEXT_CONTRAST };
  return null;
}

const ROUNDING_MARGIN = 0.05;

/** The washes rows are read on. */
const WASHES = ["hover", "hover-strong", "selected-bg"];

/** [wash] thinned until the deck's lightest (dark) or darkest (light) ink reads at 4.5:1 on it over the surfaces. */
function readableWash(wash: Rgba, values: Record<string, Rgba>, dark: boolean): Rgba {
  const surfaces = [values.bg, values.surface].filter((c): c is Rgba => !!c);
  const ink = dark ? WHITE : BLACK;
  let a = wash.a;
  while (a > 0 && surfaces.some((s) => contrast(ink, alphaBlend(withAlpha(wash, a), s)) < TEXT_CONTRAST + 1)) a = Math.max(0, a - 0.02);
  return withAlpha(wash, a);
}

/** [values] with [colors] laid over them, each text or mark colour lifted until it reads on what it sits on. */
function overridden(values: Record<string, Rgba>, colors: Record<string, Rgba>, dark: boolean): Record<string, Rgba> {
  const out = { ...values };
  // Grounds first, then the fills inks sit on, so each colour is held against the new ones.
  const rank = (name: string) => {
    const held = heldFor(name, out);
    return held === null ? 0 : held.ink ? 2 : 1;
  };
  const names = Object.keys(colors).sort((a, b) => rank(a) - rank(b));
  const hold = (name: string, colour: Rgba) => {
    const held = heldFor(name, out);
    if (!held || colour.a < 1) return colour;
    // Held a little past the floor, so the CSS's whole bytes cannot round it back under.
    const min = held.min + ROUNDING_MARGIN;
    // An ink can take either extreme, so the one that reads better is the start.
    if (held.ink && contrast(colour, held.on[0]!) < min) return bestInk(held.on[0]!, [colour, ...INKS]);
    return legible(colour, held.on, dark, min);
  };
  for (const name of names) {
    if (!(name in values)) continue;
    let colour = colors[name]!;
    // A wash rows are read on is thinned until the strongest text the deck can draw still reads on it.
    if (WASHES.includes(name)) colour = readableWash(colour, out, dark);
    out[name] = hold(name, colour);
  }
  // Everything held that was not given, held again against grounds that may have moved, in rank order; what still reads is kept.
  for (const name of Object.keys(out).sort((a, b) => rank(a) - rank(b))) {
    if (!colors[name] && rank(name) > 0) out[name] = hold(name, out[name]!);
  }
  return out;
}

/** The deck's `--cs-*` values as CSS text, keyed by vision ("standard" first): every value for standard, only what a vision changes for the rest. */
export function deckValues(tokens: SemanticTokens, extras: DeckExtras = {}): Record<Vision, Record<string, string>> {
  // A dark deck is deepened as it is registered.
  const built = tokens.dark ? deepened(tokens) : tokens;
  const colours = toCsColors(built);
  const css = (values: Record<string, Rgba>) => Object.fromEntries(Object.entries(values).map(([k, v]) => [k, toCss(v)]));
  const values = overridden({ ...colourValues(colours), ...terminal(colours, built.dark, "standard") }, extras.colors ?? {}, built.dark);
  const drawn: Record<string, string> = { ...css(values), frame: extras.frame ?? frame(colours) };
  // Every token a built-in theme sets, in the order tokens.css writes them.
  const standard: Record<string, string> = Object.fromEntries(DECK_TOKENS.map((name) => [name, drawn[name]!]));
  if (extras.radius !== undefined) {
    for (const [size, px] of Object.entries(RADII)) standard[`radius-${size}`] = `${Math.round(px * extras.radius * 10) / 10}px`;
  }
  if (extras.font?.ui) standard["font-ui"] = extras.font.ui;
  if (extras.font?.mono) standard["font-mono"] = extras.font.mono;
  const out: Record<Vision, Record<string, string>> = { standard, deuteranomaly: {}, protanomaly: {}, deuteranopia: {}, protanopia: {} };
  for (const vision of VISION_KEYS) {
    const seen = adapt(colours, vision);
    // The frame is drawn from the adapted info fill.
    const all: Record<string, string> = { ...css(colourValues(seen)), ...css(terminal(seen, built.dark, vision)), frame: frame(seen) };
    out[vision] = Object.fromEntries(Object.entries(all).filter(([k, v]) => standard[k] !== v));
  }
  return out;
}

/** A deck's stylesheet under `[data-theme="key"]`, as tokens.css writes a built-in's. */
export function deckCss(key: string, tokens: SemanticTokens, extras: DeckExtras = {}): string {
  const values = deckValues(tokens, extras);
  const block = (selector: string, entries: Record<string, string>, scheme?: string) =>
    `${selector} {\n${scheme ? `  color-scheme: ${scheme};\n` : ""}${Object.entries(entries)
      .map(([k, v]) => `  --cs-${k}: ${v};\n`)
      .join("")}}\n`;
  // A key is `custom.` and the id's lowercase letters, digits and dashes, so it needs no escaping in quotes.
  const id = key;
  let out = block(`[data-theme="${id}"]`, values.standard, tokens.dark ? "dark" : "light");
  for (const vision of VISION_KEYS) {
    if (Object.keys(values[vision]).length > 0) out += block(`[data-theme="${id}"][data-vision="${vision}"]`, values[vision]);
  }
  return out;
}
