// The live chat run (COM-229): the real app on the real engine, one window
// per agent harness side by side, each with a real agent turn in every fold
// mode, the chat watched frame by frame for a row that goes or a line that
// jumps. `npm run e2e:chat`; CS_E2E_HARNESSES=claude,codex picks harnesses.
// Local only: it spends real agent turns on each harness.
import { defineConfig } from "@playwright/test";

const harnesses = (process.env.CS_E2E_HARNESSES ?? "claude,codex,grok,antigravity").split(",").filter(Boolean);

export default defineConfig({
  testDir: ".",
  outputDir: "../.out/chat-results",
  // One worker, one app, one engine and one scratch home per harness: the windows run side by side.
  workers: harnesses.length,
  fullyParallel: true,
  retries: 0,
  timeout: Number(process.env.CS_E2E_TIMEOUT_MIN ?? 30) * 60_000,
  expect: { timeout: 20_000 },
  reporter: [["list"], ["html", { outputFolder: "../.out/chat-report", open: "never" }]],
  use: { trace: "retain-on-failure", screenshot: "off", video: "off" },
});
