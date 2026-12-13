// The end-to-end thread suite: the real app on the real engine with a real
// agent, on a scratch data root. `npm run e2e` (README: "End-to-end thread
// suite"). Never run from CI: it spends agent turns and opens a window.
import { defineConfig } from "@playwright/test";

const minutes = (n: number) => n * 60_000;

export default defineConfig({
  testDir: "./specs",
  outputDir: "./.out/results",
  // One app, one engine and one scratch home for the whole run: scenarios build on each other.
  workers: 1,
  fullyParallel: false,
  retries: 0,
  timeout: minutes(Number(process.env.CS_E2E_TIMEOUT_MIN ?? 12)),
  expect: {
    timeout: 20_000,
    // Masks cover everything an agent writes or a clock moves; what is left is the app's own drawing.
    toHaveScreenshot: { maxDiffPixelRatio: 0.02, animations: "disabled", caret: "hide" },
  },
  // A first run on a platform writes its pictures; `npm run e2e -- -u` rewrites them after a deliberate change.
  updateSnapshots: "missing",
  snapshotPathTemplate: "{testDir}/__screenshots__/{platform}/{arg}{ext}",
  reporter: [["list"], ["html", { outputFolder: "./.out/report", open: "never" }]],
  use: { trace: "retain-on-failure", screenshot: "off", video: "off" },
});
