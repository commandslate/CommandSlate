// Builds the three bundles Electron loads (main, preload and the renderer), and the phone page.
import { resolve } from "node:path";

import { build } from "vite";

import { buildAppleSpeech, buildKokoroSidecar, buildMainAndPreload, buildPhonePage, here, renderer } from "./bundles.mjs";

// Always React's production build. Vite builds for whatever NODE_ENV says, and
// a shell inside a dev window has `development` (see dev.mjs), which would
// ship React's development build: several times the allocations, and slower.
process.env.NODE_ENV = "production";

buildKokoroSidecar();
buildAppleSpeech();
await buildMainAndPreload();
await build({
  ...renderer,
  mode: "production",
  logLevel: "warn",
  build: {
    outDir: resolve(here, "dist/renderer"),
    emptyOutDir: true,
    chunkSizeWarningLimit: 4000,
    // The Chromium Electron 45 ships, so CSS goes out as written. For an
    // older target lightningcss rewrites light-dark() into a pair of
    // fallbacks that hold only where color-scheme is set in a stylesheet;
    // a custom theme sets it from script, and its chart and button colours
    // came out as two colours run together.
    target: "chrome156",
    cssTarget: "chrome156",
    // `--keep-names` (npm run perf): components and functions keep the names
    // they were written with, so a measurement can say which rendered and ran.
    ...(process.argv.includes("--keep-names") ? { rolldownOptions: { output: { keepNames: true } } } : {}),
  },
});
await buildPhonePage();
