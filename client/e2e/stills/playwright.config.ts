// The website's product stills: `npm run stills` (README: "Website stills").
// One real agent turn, so never run from CI.
import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: ".",
  outputDir: "../.out/stills-results",
  workers: 1,
  retries: 0,
  timeout: 15 * 60_000,
  expect: { timeout: 20_000 },
  reporter: [["list"]],
  use: { trace: "off", screenshot: "off", video: "off" },
});
