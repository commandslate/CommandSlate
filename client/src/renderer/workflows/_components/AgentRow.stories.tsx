import type { Meta, StoryObj } from "@storybook/react-vite";
import { action } from "storybook/actions";

import { FAILED_RUN, REVIEW_RUN, STOPPED_RUN } from "../../../../.storybook/samples/workflows.ts";
import { AgentRow } from "./AgentRow.tsx";

const meta = {
  title: "Workflows/AgentRow",
  component: AgentRow,
  args: { run: REVIEW_RUN, agent: REVIEW_RUN.agents[1]!, onOpen: action("open") },
  decorators: [
    (Story) => (
      <div style={{ maxWidth: 400 }}>
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof AgentRow>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Working: what it is doing now. */
export const Running: Story = {};

/** Done: its result in a line. */
export const Done: Story = { args: { agent: REVIEW_RUN.agents[0]! } };

export const Queued: Story = { args: { agent: REVIEW_RUN.agents[3]! } };

export const Failed: Story = { args: { run: FAILED_RUN, agent: FAILED_RUN.agents[0]! } };

/** Never settled before its run ended. */
export const Stopped: Story = { args: { run: STOPPED_RUN, agent: STOPPED_RUN.agents[0]! } };

/** Under 240 wide: the state and numbers go under the label. */
export const Narrow: Story = {
  decorators: [
    (Story) => (
      <div style={{ width: 220 }}>
        <Story />
      </div>
    ),
  ],
};
