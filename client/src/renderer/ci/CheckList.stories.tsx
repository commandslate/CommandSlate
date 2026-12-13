import type { Meta, StoryObj } from "@storybook/react-vite";

import { CHECKS_FAILING, CHECKS_MANY, CHECKS_RUNNING } from "../../../.storybook/samples/sidebar.tsx";
import { CheckList } from "./CheckList.tsx";

/**
 * One repo's checks as the hover card and Source Control show them: the
 * failing first, each with its state and duration, opening its page.
 */
const meta = {
  title: "CI/CheckList",
  component: CheckList,
  decorators: [(Story) => <div style={{ width: 280 }}>{Story()}</div>],
  args: { repo: "acme-api", branch: "feature/rate-limit", state: "failed", checks: CHECKS_FAILING, now: Date.now() },
} satisfies Meta<typeof CheckList>;

export default meta;
type Story = StoryObj<typeof meta>;

/** One failing, one allowed to fail (sorted with the skipped), the rest passed. */
export const Failing: Story = {};

/** Running counts up from its start; pending has not started. */
export const Running: Story = { args: { state: "running", checks: CHECKS_RUNNING } };

/** Fourteen checks: ten shown, then how many more. */
export const Many: Story = { args: { checks: CHECKS_MANY } };

/** GitHub's `workflow / job` names: the workflow quiet, the job leading. */
export const Stages: Story = {
  args: {
    checks: CHECKS_FAILING.map((check, i) => ({ ...check, name: `${i % 2 ? "Release" : "CI"} / ${check.name}` })),
  },
};

/** A branch name too long for the line. */
export const LongBranch: Story = { args: { branch: "feature/the-rate-limiter-for-the-public-api-and-the-partner-api" } };

export const BothThemes: Story = { parameters: { layout: "fullscreen" }, globals: { theme: "side-by-side" } };
