// The working status run (watch1): the real app on the real engine, one
// thread on a real Claude Code agent, showing as working only on a turn or
// for what its agent waits on. `npm run e2e:working`. Local only: it spends
// real agent turns.
import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: ".",
  outputDir: "../.out/working-results",
  workers: 1,
  retries: 0,
  timeout: Number(process.env.CS_E2E_TIMEOUT_MIN ?? 15) * 60_000,
  expect: { timeout: 20_000 },
  reporter: [["list"], ["html", { outputFolder: "../.out/working-report", open: "never" }]],
  use: { trace: "retain-on-failure", screenshot: "off", video: "off" },
});
