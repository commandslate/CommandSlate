import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, within } from "storybook/test";

import { JobLog, type LogRead } from "./JobLog.tsx";

const ESC = "\u001b";
const JOB = "https://github.com/acme/acme-api/actions/runs/4410/job/12";

const CARGO_LOG = [
  "$ cargo test --workspace",
  "   Compiling cs-engine v0.1.0 (/builds/command-slate/rust/engine)",
  "    Finished `test` profile [unoptimized + debuginfo] target(s) in 14.21s",
  "     Running unittests src/lib.rs (target/debug/deps/cs_engine)",
  "test workspaces::tests::a_dir_name_is_the_root_leaf_and_the_folder_set_hash ... ok",
  "test workspace_settings::tests::a_write_keeps_the_keys_it_does_not_name_and_shows_only_listed_ones ... ok",
  "test worktree_archive::tests::a_failed_restore_takes_back_the_branch_it_made_again ... ok",
  "test worktree_cleanup::tests::a_landed_branchs_build_goes_after_an_hour_quiet_unless_new_work_is_under_way ... ignored",
  "test worktree_guard::tests::a_pending_sweep_deletes_only_folders_git_does_not_list ... FAILED",
  "warning: unused variable: `kept`",
  "  --> src/worktree_guard.rs:84:9",
  "test result: FAILED. 14 passed; 1 failed; 1 ignored; 0 measured",
].join("\n");

const JS_FAILURE_LOG = [
  "# test (ubuntu) / Run tests",
  "  ✓ refills a drained bucket (4 ms)",
  "  ✓ resets counters on window rollover (2 ms)",
  "  ✕ rejects the 101st request in a window (31 ms)",
  "",
  "    Expected: 429",
  "    Received: 200",
  "",
  "      at test/bucket.test.ts:48:27",
  "Tests: 1 failed, 37 passed, 38 total",
  "##[error]Process completed with exit code 1.",
].join("\n");

/** Steps as the engine writes gh's log: the ones that went well start folded, the failing last one open. */
const STEPS_LOG = [
  "# build / Set up job",
  "Current runner version: '2.321.0'",
  "Operating System: Ubuntu 24.04.1 LTS",
  "Runner Image: ubuntu-24.04",
  "# build / Checkout",
  "Syncing repository: acme/acme-api",
  "Fetching the repository",
  "HEAD is now at 4f2c9a1 feat(api): rate limit per account",
  "# build / Install",
  "$ npm ci",
  "added 812 packages in 9s",
  "npm warn deprecated inflight@1.0.6: This module is not supported",
  "# build / Run tests",
  "$ npm test",
  "  ✓ refills a drained bucket (4 ms)",
  "  ✕ rejects the 101st request in a window (31 ms)",
  "    Expected: 429",
  "    Received: 200",
  "Tests: 1 failed, 37 passed, 38 total",
  "##[error]Process completed with exit code 1.",
].join("\n");

/** A job that coloured its own output, as an unstripped log would carry it. */
const ANSI_LOG = [
  `${ESC}[1m> acme-api@2.4.0 lint${ESC}[0m`,
  `${ESC}[4m/builds/acme-api/src/limiter.ts${ESC}[24m`,
  `  ${ESC}[2m12:7${ESC}[22m  ${ESC}[31merror${ESC}[39m  'kept' is assigned a value but never used  ${ESC}[2mno-unused-vars${ESC}[22m`,
  `  ${ESC}[2m40:1${ESC}[22m  ${ESC}[33mwarning${ESC}[39m  Unexpected console statement  ${ESC}[2mno-console${ESC}[22m`,
  "",
  `${ESC}[31m${ESC}[1m✖ 2 problems (1 error, 1 warning)${ESC}[22m${ESC}[39m`,
  `${ESC}[36minfo${ESC}[39m Visit ${ESC}[94mhttps://eslint.org/docs/rules${ESC}[39m for the rules.`,
  `${ESC}[32m✓${ESC}[39m types ${ESC}[90m(1.2s)${ESC}[39m`,
].join("\n");

const LONG_LINE_LOG = [
  "$ node scripts/check-bundle.mjs --budget 250kb --report dist/report.json --fail-on-regression --compare origin/main",
  "dist/assets/index-4f2c9a1b.js  248.12 kB │ gzip: 79.40 kB │ map: 1,204.55 kB │ budget: 250 kB │ delta vs origin/main: +3.21 kB (+1.31%)",
  "Error: bundle dist/assets/vendor-81ac22.js is 262.40 kB, over its 250 kB budget by 12.40 kB; the largest additions are lodash-es (+6.1 kB) and date-fns/locale (+4.8 kB)",
].join("\n");

/**
 * One CI job's log tail as a small terminal: numbered lines in the job's own
 * colours, steps that fold, and a header that stays put with the line count,
 * a jump through the errors, fold, wrap, copy and open.
 */
const meta = {
  title: "CI/JobLog",
  component: JobLog,
  decorators: [(Story) => <div style={{ width: 640 }}>{Story()}</div>],
  args: { read: async (): Promise<LogRead> => ({ text: CARGO_LOG }), url: JOB },
} satisfies Meta<typeof JobLog>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Cargo test output with passed, ignored, failed and warning lines. */
export const CargoTests: Story = {};

/** GitHub Actions step header and JS test failure. */
export const JsFailure: Story = { args: { read: async () => ({ text: JS_FAILURE_LOG }) } };

/** Four steps: the three that went well start folded, saying how many lines each holds; the failing last one is open. */
export const FoldedSteps: Story = {
  args: { read: async () => ({ text: STEPS_LOG }) },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const folds = await canvas.findAllByRole("button", { name: "Show this step's lines" });
    await expect(folds).toHaveLength(3);
    await userEvent.click(folds[0]!);
    await expect(canvas.getByText("Operating System: Ubuntu 24.04.1 LTS")).toBeVisible();
  },
};

/** A log the job coloured itself, drawn in the theme's own terminal colours. */
export const AnsiColours: Story = { args: { read: async () => ({ text: ANSI_LOG }) } };

/** Lines longer than the frame scroll sideways until wrapped. */
export const LongLines: Story = { args: { read: async () => ({ text: LONG_LINE_LOG }) } };

/** Wrapped: the header's wrap key, pressed. */
export const Wrapped: Story = {
  args: { read: async () => ({ text: LONG_LINE_LOG }) },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(await canvas.findByRole("button", { name: "Wrap long lines" }));
    await expect(canvasElement.querySelector("[data-pr-log=read]")).toHaveAttribute("data-wrap");
  },
};

/** While the log is read: the frame, its header saying so, and lines that shimmer. */
export const Reading: Story = { args: { read: () => new Promise(() => undefined) } };

/** The host would not give the log. */
export const Unreadable: Story = { args: { read: async () => ({ error: "gh: HTTP 410: The log has expired." }) } };

/** No job page to open: the header drops Open. */
export const WithoutOpen: Story = { args: { url: undefined, read: async () => ({ text: JS_FAILURE_LOG }) } };

export const BothThemes: Story = { args: { read: async () => ({ text: STEPS_LOG }) }, parameters: { layout: "fullscreen" }, globals: { theme: "side-by-side" } };
