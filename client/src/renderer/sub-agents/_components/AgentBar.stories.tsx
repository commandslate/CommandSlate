import type { Meta, StoryObj } from "@storybook/react-vite";
import { action } from "storybook/actions";

import { EXPLORER, REVIEWER } from "../../../../.storybook/samples/subAgents.tsx";
import { AgentBar } from "./AgentBar.tsx";

const meta = {
  title: "SubAgents/AgentBar",
  component: AgentBar,
  args: { agent: EXPLORER, now: Date.now() },
  argTypes: { agent: { control: "object" }, now: { control: "number" } },
  decorators: [
    (Story) => (
      <div style={{ maxWidth: 420 }}>
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof AgentBar>;

export default meta;
type Story = StoryObj<typeof meta>;

/** At work, with its plan and a Stop of its own. */
export const Working: Story = { args: { onStop: action("stop") } };

export const Finished: Story = { args: { agent: REVIEWER } };
