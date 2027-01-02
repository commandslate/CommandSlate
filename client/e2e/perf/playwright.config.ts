// The measurement run: the real app on the real engine with one real Claude
// Code turn, measured at rest and while it works. `npm run perf` (README:
// "Measurement run"). Local only: it spends one agent turn and opens a window,
// which must stay in front and uncovered for the numbers to mean anything.
import { existsSync } from "node:fs";
import { resolve } from "node:path";

import { defineConfig } from "@playwright/test";

// The engine as it ships, when one is built (`cargo build --release` in rust/engine): a debug engine's own CPU reads several times higher.
const release = resolve(import.meta.dirname, "../../../rust/engine/target/release/cs-engine");
if (!process.env.CS_ENGINE && existsSync(release)) process.env.CS_ENGINE = release;

export default defineConfig({
  testDir: ".",
  outputDir: "../.out/perf-results",
  workers: 1,
  retries: 0,
  timeout: Number(process.env.CS_E2E_TIMEOUT_MIN ?? 15) * 60_000,
  expect: { timeout: 20_000 },
  reporter: [["list"]],
  // No trace, picture or video of Playwright's own: each one is work the window would be measured doing.
  use: { trace: "off", screenshot: "off", video: "off" },
});
