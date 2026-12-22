// tokens.css is written from the theme table, and a deck drawn at run time
// sets the same tokens a built-in does.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { customThemes } from "../../lib/customThemes.ts";
import { deckValues } from "../../lib/deck.ts";
import { DECK_TOKENS, LAYER_TOKENS, VISION_TOKENS } from "./names.ts";
import { renderTokensCss } from "./render.ts";
import { ROOT, THEMES } from "./themes.ts";

test("tokens.css is what the theme table writes (run node tool/tokens.mjs)", () => {
  const css = readFileSync(new URL("../tokens.css", import.meta.url), "utf8");
  assert.equal(css, renderTokensCss());
});

test("every built-in theme sets every deck token, and a vision only the tokens it may change", () => {
  for (const [key, theme] of Object.entries(THEMES)) {
    assert.deepEqual(Object.keys(theme.tokens).sort(), [...DECK_TOKENS].sort(), key);
    for (const [vision, values] of Object.entries(("visions" in theme ? theme.visions : undefined) ?? {})) {
      for (const name of Object.keys(values)) assert.ok((VISION_TOKENS as readonly string[]).includes(name), `${key} ${vision} sets ${name}`);
    }
  }
});

test("the stacking layers rise in the order they are listed", () => {
  const values = LAYER_TOKENS.map((name) => Number(ROOT[name]));
  assert.ok(values.every(Number.isInteger), String(values));
  assert.deepEqual(values, [...values].sort((a, b) => a - b));
  assert.equal(new Set(values).size, values.length);
});

test("no stylesheet sets a corner of 4px or more, or a font weight off 400/500/600/700, as a bare number", () => {
  const root = fileURLToPath(new URL("../..", import.meta.url));
  const bare: string[] = [];
  for (const file of readdirSync(root, { recursive: true, encoding: "utf8" })) {
    if (!file.endsWith(".scss")) continue;
    const scss = readFileSync(join(root, file), "utf8");
    // A value of numbers alone; a calc() on a token is the token's.
    for (const m of scss.matchAll(/border-radius:\s*([\d.px\s]+);/g)) if (m[1]!.split(/\s+/).some((v) => parseFloat(v) >= 4)) bare.push(`${file}: ${m[0]}`);
    for (const m of scss.matchAll(/font-weight:\s*(\d+)/g)) if (!["400", "500", "600", "700"].includes(m[1]!)) bare.push(`${file}: ${m[0]}`);
  }
  assert.deepEqual(bare, []);
});

test("no stylesheet sets a z-index of 20 or more as a bare number", () => {
  const root = fileURLToPath(new URL("../../", import.meta.url));
  const bare: string[] = [];
  for (const file of readdirSync(root, { recursive: true, encoding: "utf8" })) {
    if (!file.endsWith(".scss")) continue;
    for (const m of readFileSync(join(root, file), "utf8").matchAll(/z-index:\s*(-?\d+)/g)) if (Number(m[1]) >= 20) bare.push(`${file}: ${m[0]}`);
  }
  assert.deepEqual(bare, []);
});

test("a theme drawn at run time sets the built-ins' tokens, in their order", () => {
  const [theme] = customThemes([{ id: "plain", name: "Plain", dark: true }]);
  const { standard, ...visions } = deckValues(theme!.tokens, theme!.extras);
  assert.deepEqual(Object.keys(standard), [...DECK_TOKENS]);
  for (const [vision, values] of Object.entries(visions)) {
    for (const name of Object.keys(values)) assert.ok((DECK_TOKENS as readonly string[]).includes(name), `${vision} sets ${name}`);
  }
});
