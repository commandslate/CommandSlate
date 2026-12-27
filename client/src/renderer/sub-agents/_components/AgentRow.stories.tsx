import type { Meta, StoryObj } from "@storybook/react-vite";
import { fn } from "storybook/test";

import { EXPLORER, MIGRATOR, REVIEWER } from "../../../../.storybook/samples/subAgents.tsx";
import { AgentRow } from "./AgentRow.tsx";

const meta = {
  title: "SubAgents/AgentRow",
  component: AgentRow,
  args: { agent: EXPLORER, now: Date.now(), onOpen: fn() },
  argTypes: { agent: { control: "object" } },
  decorators: [
    (Story) => (
      <div style={{ maxWidth: 420 }}>
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof AgentRow>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Working: Story = {};

/** One that can be stopped alone. */
export const Stoppable: Story = { args: { onStop: fn() } };

export const Finished: Story = { args: { agent: REVIEWER } };

export const Failed: Story = { args: { agent: MIGRATOR } };
