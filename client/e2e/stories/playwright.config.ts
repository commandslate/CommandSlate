// The stories run: every story with a play function in the built Storybook,
// opened in headless Chromium and played, failed if it throws. `npm run test-stories`
// (README: "Stories run"). No app, no engine and no agent: safe in CI.
import { defineConfig } from "@playwright/test";

const port = Number(process.env.CS_STORIES_PORT ?? 6106);

export default defineConfig({
  testDir: ".",
  outputDir: "../.out/stories-results",
  fullyParallel: true,
  retries: 0,
  timeout: 30_000,
  reporter: [["dot"], ["json", { outputFile: "../.out/stories.json" }]],
  use: { baseURL: `http://127.0.0.1:${port}`, trace: "off", screenshot: "off", video: "off", viewport: { width: 1280, height: 800 } },
  projects: [{ name: "chromium", use: { browserName: "chromium" } }],
  webServer: { command: "node e2e/stories/serve.mjs", cwd: "../..", url: `http://127.0.0.1:${port}/index.json`, reuseExistingServer: !process.env.CI },
});
