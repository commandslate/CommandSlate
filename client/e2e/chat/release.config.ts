// The 0.1.4 release check: the real app on the real engine with real agents,
// one window per harness side by side, each on a fresh scratch profile.
// `npm run e2e:release`; CS_E2E_HARNESSES=claude,codex picks harnesses, CS_E2E_RELEASE_SPECS=edges the edge cases only.
// Local only: it spends real agent turns on each harness.
import { defineConfig } from "@playwright/test";

const harnesses = (process.env.CS_E2E_HARNESSES ?? "claude,codex,grok,antigravity").split(",").filter(Boolean);

// release.spec.ts sits beside live-chat.spec.ts, which the chat config runs by its folder: it runs only under this config.
process.env.CS_E2E_RELEASE = "1";

export default defineConfig({
  testDir: ".",
  // CS_E2E_RELEASE_SPECS=main or =edges runs one of the two (release.spec.ts, release-edges.spec.ts); both by default.
  testMatch: (process.env.CS_E2E_RELEASE_SPECS ?? "main,edges")
    .split(",")
    .map((s) => (s.trim() === "edges" ? "release-edges.spec.ts" : "release.spec.ts")),
  outputDir: "../.out/release-results",
  workers: harnesses.length,
  fullyParallel: true,
  retries: 0,
  timeout: Number(process.env.CS_E2E_TIMEOUT_MIN ?? 25) * 60_000,
  expect: { timeout: 20_000 },
  reporter: [["list"], ["html", { outputFolder: "../.out/release-report", open: "never" }]],
  use: { trace: "retain-on-failure", screenshot: "off", video: "off" },
});
