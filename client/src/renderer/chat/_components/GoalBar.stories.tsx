import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, userEvent } from "storybook/test";

import type { ThreadGoal } from "../../../engine/wire.ts";
import { GoalBar } from "./GoalBar.tsx";

const OBJECTIVE = "Key the API rate limiter on the account for signed-in requests\n\nVisitors keep the IP bucket. The dashboard and alerts stay on IP counts.";

const goal = (fields: Partial<ThreadGoal>): ThreadGoal => ({ objective: OBJECTIVE, status: "pursuing", elapsedMs: 754_000, ...fields });

const meta = {
  title: "Chat/GoalBar",
  component: GoalBar,
  args: { goal: goal({}), onChange: fn() },
  argTypes: {
    goal: { control: "object" },
  },
} satisfies Meta<typeof GoalBar>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Being worked on: the clock runs, and it can be paused. */
export const Pursuing: Story = {};

export const Paused: Story = { args: { goal: goal({ status: "paused", note: "Paused by the operator" }) } };

/** Blocked, with the agent's reason under the line. */
export const Blocked: Story = {
  args: { goal: goal({ status: "blocked", elapsedMs: 3_725_000, note: "The staging database refuses connections from this machine; the limiter's integration test cannot run." }) },
};

/** Complete, with the agent's summary; only Clear is left. */
export const Complete: Story = {
  args: { goal: goal({ status: "complete", elapsedMs: 2_410_000, note: "Signed-in requests now use the account bucket; visitors keep the IP. Tests pass in all three services." }) },
};

/** Read-only, as a chat without a hand on its goal shows it. */
export const NoActions: Story = { args: { onChange: undefined } };

export const LongObjective: Story = {
  args: {
    goal: goal({
      objective:
        "Move every service's rate limiting onto the shared limiter package, key it on the account for signed-in requests and on the IP for visitors, keep the old headers for a release so clients can switch, and document the new limits in the API reference",
    }),
  },
};

/** Edit opens the line as a field; Enter saves, Escape leaves it. */
export const Editing: Story = {
  play: async ({ canvasElement }) => {
    await userEvent.click(canvasElement.querySelector('[data-action="goal-edit"]')!);
    await expect(canvasElement.querySelector("input")).toHaveFocus();
  },
};

/** No goal: nothing drawn. */
export const NoGoal: Story = { args: { goal: undefined } };
