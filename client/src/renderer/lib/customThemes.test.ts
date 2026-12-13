// A theme an agent saves is worn by the operator as it comes, so however
// careless its colours, the deck drawn from it must stay readable. And the
// built-in decks must stay readable too: their values are set by hand in the
// theme table (styles/tokens/themes.ts).
import assert from "node:assert/strict";
import { test } from "node:test";

import { VISION_KEYS, type ThemeSpec } from "../styles/tokens/names.ts";
import { THEMES } from "../styles/tokens/themes.ts";
import { alphaBlend, contrast, parseColour, type Rgba } from "./colour.ts";
import { customThemes } from "./customThemes.ts";
import { deckValues } from "./deck.ts";

const STATUS = ["success", "warning", "danger", "info"];

/** Every pair under its WCAG floor in [deck]: text 4.5:1 on the grounds and rows it is read on, inks on their fills, marks 3:1. */
function shortfalls(deck: Record<string, string>): string[] {
  const c = (name: string): Rgba => {
    const colour = parseColour(deck[name] ?? "");
    assert.ok(colour, `${name} is a colour, not ${deck[name]}`);
    return colour;
  };
  const bg = c("bg");
  const solid = (name: string, under: Rgba = bg) => alphaBlend(c(name), under);
  const surface = solid("surface");
  const grounds: Record<string, Rgba> = { bg, surface, raised: solid("surface-raised"), list: solid("panel-list") };
  for (const wash of ["hover", "selected-bg"]) for (const g of ["bg", "surface"]) grounds[`${wash}/${g}`] = alphaBlend(c(wash), grounds[g]!);
  const out: string[] = [];
  const check = (fg: string, on: string[], min: number) => {
    for (const g of on) {
      const ground = grounds[g] ?? solid(g);
      const r = contrast(alphaBlend(c(fg), ground), ground);
      if (r < min - 0.005) out.push(`${fg} on ${g} ${r.toFixed(2)}`);
    }
  };
  for (const text of ["text-primary", "text-secondary", "text-tertiary", "accent-text"]) check(text, Object.keys(grounds), 4.5);
  check("on-accent", ["accent-solid"], 4.5);
  for (const s of STATUS) {
    check(`${s}-text`, ["bg", "surface"], 4.5);
    check(`${s}-on-fill`, [`${s}-fill`], 4.5);
    check(`${s}-fill`, ["bg", "surface"], 3);
  }
  check("term-fg", ["term-bg"], 4.5);
  return out;
}

/** Themes as an agent might write them, several careless on purpose. */
const CARELESS: Record<string, unknown>[] = [
  { id: "mush", name: "Mush", dark: true, tokens: { background: "#202020", surface: "#262626", textMuted: "#333333", textSecondary: "#444444", primary: "#202060", onPrimary: "#101010" } },
  { id: "pastel", name: "Pastel", dark: false, tokens: { accent: "#ffd1e8", primary: "#ffc2dd", onPrimary: "#ffffff", textMuted: "#d0b0c0", success: "#c0f0c0", warning: "#fff0a0" } },
  { id: "black", name: "Black", dark: true, tokens: { background: "#000000", surface: "#000000", textMuted: "#3a3a3a" } },
  { id: "white", name: "White", dark: false, tokens: { background: "#ffffff", surface: "#ffffff", textMuted: "#eeeeee" } },
  { id: "mid", name: "Mid", dark: true, tokens: { background: "#4a4a4a", surface: "#555555", textPrimary: "#9a9a9a", textMuted: "#7a7a7a" } },
  { id: "loud-select", name: "Loud select", dark: true, basedOn: "netrunner", colors: { "selected-bg": "#ff2e97aa", surface: "#3a3350", "text-tertiary": "#3a3f44" } },
  { id: "moved-ground", name: "Moved ground", dark: false, colors: { bg: "#9aa0a8", "accent-solid": "#f0f0f0", "text-secondary": "#d0d0d0", "danger-fill": "#ffe0e0" } },
];

test("a theme with careless colours still draws a readable deck", () => {
  const themes = customThemes(CARELESS);
  assert.equal(themes.length, CARELESS.length);
  for (const theme of themes) {
    assert.deepEqual(shortfalls(deckValues(theme.tokens, theme.extras).standard), [], theme.key);
  }
});

test("every built-in deck, under every colour vision, is readable", () => {
  const themes = Object.entries(THEMES) as [string, ThemeSpec][];
  assert.ok(themes.length >= 19);
  for (const [key, theme] of themes) {
    for (const vision of [null, ...VISION_KEYS]) {
      const deck = { ...theme.tokens, ...(vision ? theme.visions?.[vision] : {}) };
      assert.deepEqual(shortfalls(deck), [], `${key}${vision ? ` (${vision})` : ""}`);
    }
  }
});
