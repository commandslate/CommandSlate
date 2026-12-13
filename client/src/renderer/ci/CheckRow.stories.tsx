import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, userEvent, within } from "storybook/test";

import type { CiCheck } from "./ci.ts";
import { CheckRow } from "./CheckRow.tsx";

const NOW = Date.now();
const RUN = "https://github.com/acme/acme-api/actions/runs/4410/job";
const job = (name: string, state: CiCheck["state"], tookSeconds?: number, more: Partial<CiCheck> = {}): CiCheck => {
  const startedAt = NOW - 20 * 60_000;
  return { name, state, url: `${RUN}/${name.length}`, startedAt, ...(tookSeconds !== undefined ? { finishedAt: startedAt + tookSeconds * 1000 } : {}), ...more };
};

const LOG = ["# CI / test (ubuntu)", "$ npm test", "  ✓ refills a drained bucket (4 ms)", "  ✕ rejects the 101st request in a window (31 ms)", "    Expected: 429", "    Received: 200", "##[error]Process completed with exit code 1."].join("\n");
const readLog = async () => ({ text: LOG });

/**
 * One CI job as Checks and Pull requests draw it: its mark, stage and name,
 * allowed-to-fail, how long it took (or has run), then Log and Open on hover
 * and, for a failure that counts, the key that hands it on.
 */
const meta = {
  title: "CI/CheckRow",
  component: CheckRow,
  decorators: [(Story) => <div style={{ width: 460 }}>{Story()}</div>],
  args: { check: job("CI / lint", "passed", 41), now: NOW, marker: "data-ci-check", readLog },
} satisfies Meta<typeof CheckRow>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Passed: Story = {};

/** A failure that counts: washed, edged, its tools always out, and Send to thread. */
export const Failed: Story = {
  args: { check: job("CI / test (ubuntu)", "failed", 125), failure: { kind: "send", going: false, disabled: false, onClick: fn() } },
};

/** On a project, a failure starts a thread to fix it. */
export const FailedFix: Story = {
  args: { check: job("CI / test (ubuntu)", "failed", 125), failure: { kind: "fix", going: false, disabled: false, onClick: fn() } },
};

/** Its key pressed: the log is being read for the agent. */
export const Sending: Story = {
  args: { check: job("CI / test (ubuntu)", "failed", 125), failure: { kind: "send", going: true, disabled: true, onClick: fn() } },
};

/** Failed but allowed to: a pill says it blocks nothing, and the row stays quiet. */
export const AllowedToFail: Story = { args: { check: job("coverage", "failed", 18, { allowedToFail: true }) } };

/** Running: the mark turns and its clock counts up in blue. */
export const Running: Story = { args: { check: job("CI / build", "running", undefined) } };

/** Not started: no clock, no log. */
export const Pending: Story = { args: { check: job("deploy", "pending", undefined, { startedAt: undefined }) } };

export const Skipped: Story = { args: { check: job("deploy preview", "skipped", undefined, { startedAt: undefined }) } };

/** A stage and job longer than the line: the stage gives way first. */
export const LongName: Story = {
  args: { check: job("Release pipeline for every platform / build-and-sign-the-macos-universal-binary", "passed", 1840) },
};

/** No page on the host: nothing to open or read. */
export const NoPage: Story = { args: { check: job("local hook", "passed", 3, { url: undefined }) } };

/** Its log read in place, under the name. */
export const LogOpen: Story = {
  args: { check: job("CI / test (ubuntu)", "failed", 125), failure: { kind: "send", going: false, disabled: false, onClick: fn() } },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole("button", { name: "Log" }));
    await expect(await canvas.findByText("Process completed with exit code 1.", { exact: false })).toBeVisible();
  },
};

/** Every state stacked as a panel lists them, a pixel apart. */
export const List: Story = {
  render: (args) => (
    <div style={{ display: "flex", flexDirection: "column", gap: 1 }}>
      <CheckRow {...args} check={job("CI / test (ubuntu)", "failed", 125)} failure={{ kind: "send", going: false, disabled: false, onClick: fn() }} />
      <CheckRow {...args} check={job("CI / build", "running")} />
      <CheckRow {...args} check={job("deploy", "pending", undefined, { startedAt: undefined })} />
      <CheckRow {...args} check={job("CI / lint", "passed", 41)} />
      <CheckRow {...args} check={job("CI / test (windows)", "passed", 302)} />
      <CheckRow {...args} check={job("coverage", "failed", 18, { allowedToFail: true })} />
      <CheckRow {...args} check={job("deploy preview", "skipped", undefined, { startedAt: undefined })} />
    </div>
  ),
};

export const BothThemes: Story = { ...List, parameters: { layout: "fullscreen" }, globals: { theme: "side-by-side" } };
