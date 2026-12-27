import type { Meta, StoryObj } from "@storybook/react-vite";
import { fn } from "storybook/test";

import { EXPLORER, REVIEWER, UNSTREAMED } from "../../../../.storybook/samples/subAgents.tsx";
import { AgentConversation } from "./AgentConversation.tsx";

const meta = {
  title: "SubAgents/AgentConversation",
  component: AgentConversation,
  args: { agent: EXPLORER, now: Date.now(), onBack: fn() },
  argTypes: { agent: { control: "object" } },
  decorators: [
    (Story) => (
      <div style={{ height: 560, maxWidth: 420, display: "flex", flexDirection: "column", border: "1px solid var(--cs-border)", borderRadius: 8, background: "var(--cs-surface)" }}>
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof AgentConversation>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Working: Story = { args: { onStop: fn() } };

export const Finished: Story = { args: { agent: REVIEWER } };

/** Its harness streams nothing of what it does. */
export const OutputUnavailable: Story = { args: { agent: UNSTREAMED } };
