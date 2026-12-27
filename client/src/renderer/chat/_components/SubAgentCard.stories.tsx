import type { Meta, StoryObj } from "@storybook/react-vite";

import { ABORTED, EXPLORER, MIGRATOR, REVIEWER } from "../../../../.storybook/samples/subAgents.tsx";
import { SubAgentCard } from "./SubAgentCard.tsx";

const meta = {
  title: "Chat/SubAgent/SubAgentCard",
  component: SubAgentCard,
  args: { agent: EXPLORER },
  argTypes: { agent: { control: "object" } },
  decorators: [
    (Story) => (
      <div style={{ width: 300, padding: 14, border: "1px solid var(--cs-border-strong)", borderRadius: 8, background: "var(--cs-surface-overlay)" }}>
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof SubAgentCard>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Working: Story = {};

export const Finished: Story = { args: { agent: REVIEWER } };

export const Failed: Story = { args: { agent: MIGRATOR } };

export const Stopped: Story = { args: { agent: ABORTED } };
