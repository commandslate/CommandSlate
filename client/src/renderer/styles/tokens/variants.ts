// A theme's light side, cut from the Light deck: its greys take the theme's
// own hue and its accent the theme's own, while the status colours and the
// terminal's sixteen stay as Light tuned them. So a light side keeps Light's
// contrast and steps, and reads as its dark side's kin.
import { fromHsl, parseColour, toCss, toHsl } from "../../lib/colour.ts";
import type { ThemeSpec } from "./names.ts";

/** How one light side differs from Light. */
export type LightCut = {
  label: string;
  /** The hue its papers and inks lean to, in degrees. */
  hue: number;
  /** How far the light surfaces lean to it, as HSL saturation. */
  paper: number;
  /** How far the text and the lines lean to it. */
  ink: number;
  /** Its accent, and the darker cut that text and filled controls use (4.5:1 on its surfaces, under white). */
  accent: string;
  accentStrong: string;
};

/** Light's two accent cuts, which a light side swaps for its own. */
const LIGHT_ACCENT = "#4a6491";
const LIGHT_ACCENT_STRONG = "#34496e";

/** The tokens that say a state or draw the terminal's palette: the same on every light side. */
const KEPT = /^(state-|success-|warning-|danger-|info-|term-ansi-)/;

const COLOUR = /#[0-9a-f]{6}\b|rgba?\([^)]*\)/gi;

const sameRgb = (a: string, b: string): boolean => {
  const [x, y] = [parseColour(a), parseColour(b)];
  return !!x && !!y && toCss({ ...x, a: 1 }) === toCss({ ...y, a: 1 });
};

function recolour(colour: string, cut: LightCut): string {
  const parsed = parseColour(colour);
  if (!parsed) return colour;
  for (const [from, to] of [
    [LIGHT_ACCENT, cut.accent],
    [LIGHT_ACCENT_STRONG, cut.accentStrong],
  ] as const) {
    if (sameRgb(colour, from)) return toCss({ ...parseColour(to)!, a: parsed.a });
  }
  const hsl = toHsl(parsed);
  // Pure white and black have no room for a hue.
  if (hsl.l === 0 || hsl.l === 1) return colour;
  // Papers lean a little, inks more: the lean runs between them by lightness.
  const lean = hsl.l >= 0.85 ? cut.paper : hsl.l <= 0.5 ? cut.ink : cut.ink + ((cut.paper - cut.ink) * (hsl.l - 0.5)) / 0.35;
  return toCss(fromHsl({ ...hsl, h: cut.hue, s: lean }));
}

const recut = <T extends string>(values: Readonly<Partial<Record<T, string>>>, cut: LightCut): Record<T, string> =>
  Object.fromEntries(Object.entries<string | undefined>(values).map(([name, value]) => [name, KEPT.test(name) ? value : value!.replace(COLOUR, (colour) => recolour(colour, cut))])) as Record<T, string>;

/** [light], the Light deck, as [cut]'s light side. */
export function lightSide(light: ThemeSpec, cut: LightCut): ThemeSpec {
  return {
    label: cut.label,
    scheme: "light",
    tokens: recut(light.tokens, cut),
    visions: Object.fromEntries(Object.entries(light.visions ?? {}).map(([vision, values]) => [vision, recut(values, cut)])),
  };
}

// A theme's dark side, cut from a deep Carbon the same way: its greys take the
// theme's hue, its accent the theme's own, and the status colours and the
// terminal's sixteen stay as Carbon tuned them.

/** How one dark side differs from Carbon. */
export type DarkCut = {
  label: string;
  /** The hue its grounds and inks lean to, in degrees. */
  hue: number;
  /** How far the dark surfaces lean to it, as HSL saturation. */
  paper: number;
  /** How far the text and the lines lean to it. */
  ink: number;
  /** Its accent (text and rings, 4.5:1 on its surfaces), and the fill that dark ink sits on (4.5:1 under it). */
  accent: string;
  accentSolid: string;
};

/** Carbon's two accent cuts, which a dark side swaps for its own. */
const CARBON_ACCENT = "#b9c2cb";
const CARBON_ACCENT_SOLID = "#8c939a";

function recolourDark(colour: string, cut: DarkCut): string {
  const parsed = parseColour(colour);
  if (!parsed) return colour;
  for (const [from, to] of [
    [CARBON_ACCENT, cut.accent],
    [CARBON_ACCENT_SOLID, cut.accentSolid],
  ] as const) {
    if (sameRgb(colour, from)) return toCss({ ...parseColour(to)!, a: parsed.a });
  }
  const hsl = toHsl(parsed);
  if (hsl.l === 0 || hsl.l === 1) return colour;
  // Grounds lean a little, inks more: the lean runs between them by lightness.
  const lean = hsl.l <= 0.2 ? cut.paper : hsl.l >= 0.6 ? cut.ink : cut.paper + ((cut.ink - cut.paper) * (hsl.l - 0.2)) / 0.4;
  return toCss(fromHsl({ ...hsl, h: cut.hue, s: lean }));
}

const recutDark = <T extends string>(values: Readonly<Partial<Record<T, string>>>, cut: DarkCut): Record<T, string> =>
  Object.fromEntries(Object.entries<string | undefined>(values).map(([name, value]) => [name, KEPT.test(name) ? value : value!.replace(COLOUR, (colour) => recolourDark(colour, cut))])) as Record<T, string>;

/** [carbon], the Carbon deck, as [cut]'s dark side. */
export function darkSide(carbon: ThemeSpec, cut: DarkCut): ThemeSpec {
  return {
    label: cut.label,
    scheme: "dark",
    tokens: recutDark(carbon.tokens, cut),
    visions: Object.fromEntries(Object.entries(carbon.visions ?? {}).map(([vision, values]) => [vision, recutDark(values, cut)])),
  };
}
