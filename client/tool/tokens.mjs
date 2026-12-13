// Writes src/renderer/styles/tokens.css from the theme table
// (src/renderer/styles/tokens/themes.ts). The renderer's `designTokens()`
// Vite plugin in bundles.mjs runs it for build.mjs, dev.mjs and Storybook;
// `node tool/tokens.mjs` writes it by hand, and `--check` (in `npm run
// check`) fails when the committed file is not what the table writes.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { relative, resolve } from "node:path";

import { renderTokensCss, TOKENS_CSS } from "../src/renderer/styles/tokens/render.ts";

const client = resolve(import.meta.dirname, "..");
const file = resolve(client, TOKENS_CSS);
const css = renderTokensCss();
const current = existsSync(file) ? readFileSync(file, "utf8") : null;

if (process.argv.includes("--check")) {
  if (current !== css) {
    console.error(`${relative(client, file)} is not what the theme table writes: run node tool/tokens.mjs and commit it.`);
    process.exit(1);
  }
} else if (current !== css) {
  writeFileSync(file, css);
  console.log(`Wrote ${relative(client, file)} from the theme table.`);
}
