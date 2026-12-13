// How a backdrop shows through the app: the frame is glass under a veil,
// the panels' floor is mostly opaque (the core) and a page read over the
// look is thinner (the page). The look's `glass` sets the base; the
// operator's Glass dial shifts it (`shiftByClarity`) and the Tint dial scales
// the veil and the core alone, never the blur. The page reads them as CSS
// variables on <html> while a backdrop shows (`data-backdrop`), see global.scss.
import type { Look } from "../../lib/backdrops.ts";

/**
 * The thinnest the core gets over a look as light or dark as the deck: every
 * deck's muted text holds 4.5:1 there over a mid grey behind it.
 */
export const CORE_CLEAREST = 0.74;

/**
 * The thinnest it gets over a look that fights the deck or does not say:
 * muted text holds 4.5:1 there with white behind a dark deck, or black
 * behind a light one.
 */
export const CORE_CLEAREST_FIGHTING = 0.88;

const fights = (look: Look, deckDark: boolean) => look.dark === null || look.dark !== deckDark;

/** The thinnest the veil over the frame gets at full clarity. */
export const VEIL_CLEAREST = 0.05;

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

export type GlassKnobs = { clarity: number; tint: number };

/** [base] moved by the operator's clarity (0..1, 0.5 leaves it alone): toward [clearest] above the middle, toward [frostiest] below. */
export function shiftByClarity(base: number, clearest: number, frostiest: number, clarity: number): number {
  const c = clamp(clarity, 0, 1);
  if (c >= 0.5) return base + (clearest - base) * clamp((c - 0.5) * 2, 0, 1);
  return base + (frostiest - base) * ((0.5 - c) * 2);
}

/** [alpha] scaled by the operator's tint (1 leaves it alone). */
export const tinted = (alpha: number, knobs: GlassKnobs): number => alpha * clamp(knobs.tint, 0, 1);

/** How opaque the panels' floor is over [look] on a deck, never under what keeps its text readable. */
export function coreGlassAlpha(look: Look, knobs: GlassKnobs, deckDark: boolean): number {
  const clearest = fights(look, deckDark) ? CORE_CLEAREST_FIGHTING : CORE_CLEAREST;
  const base = clamp(look.glass, clearest, 0.96);
  return Math.max(clearest, tinted(shiftByClarity(base, clearest, 1, knobs.clarity), knobs));
}

/** How opaque a page's floor is when read over the look, laid unblurred. */
export function pageGlassAlpha(look: Look, knobs: GlassKnobs): number {
  const base = clamp(look.glass - 0.3, 0.3, 0.66);
  return tinted(shiftByClarity(base, 0.25, 0.85, knobs.clarity), knobs);
}

/** The veil of the deck's ground over the look behind the frame; stronger when the look's light or dark fights the deck's. */
export function veilAlpha(deckDark: boolean, look: Look, knobs: GlassKnobs): number {
  let alpha = clamp(look.glass - 0.5, 0.1, 0.5);
  const fighting = look.dark !== null && look.dark !== deckDark;
  if (fighting) alpha = clamp(alpha + 0.3, 0, 0.85);
  return tinted(shiftByClarity(alpha, fighting ? VEIL_CLEAREST + 0.3 : VEIL_CLEAREST, 0.92, knobs.clarity), knobs);
}
