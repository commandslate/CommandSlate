// The agent-free run: the real app on the real engine with stand-in `claude`,
// `gh` and `glab` scripts first on PATH, so no agent turn is spent and no
// host is reached. `npm run e2e:shell` (README: "Agent-free run"), local only:
// the run-app-tests skill runs it.
import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: ".",
  outputDir: "../.out/shell-results",
  // One app, one engine and one scratch home: the scenarios build on each other.
  // A worker per spec file: each launches its own app, engine and scratch
  // home, so the two run side by side (2.4m one after the other, 1.3m together).
  // Within a file the scenarios still run in order (fullyParallel off).
  workers: 2,
  fullyParallel: false,
  retries: 0,
  timeout: 3 * 60_000,
  expect: { timeout: 20_000 },
  reporter: [["list"]],
  use: { trace: "retain-on-failure", screenshot: "off", video: "off" },
});
