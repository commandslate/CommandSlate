import type { Meta, StoryObj } from "@storybook/react-vite";
import { action } from "storybook/actions";

import { AGENT_READ, FAILED_RUN, REVIEW_RUN } from "../../../../.storybook/samples/workflows.ts";
import { AgentDetail, type ReadAgent } from "./AgentDetail.tsx";

const readSample: ReadAgent = async () => AGENT_READ;

const meta = {
  title: "Workflows/AgentDetail",
  component: AgentDetail,
  args: { run: REVIEW_RUN, agent: REVIEW_RUN.agents[1]!, read: readSample, onBack: action("back") },
  decorators: [
    (Story) => (
      <div style={{ height: 600, maxWidth: 420, display: "flex", flexDirection: "column", border: "1px solid var(--cs-border)", borderRadius: 8, background: "var(--cs-surface)" }}>
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof AgentDetail>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Working: its task, its last calls, read again while it works. */
export const Running: Story = {};

/** Done, with what it returned. */
export const Done: Story = { args: { agent: REVIEW_RUN.agents[0]! } };

export const Failed: Story = { args: { run: FAILED_RUN, agent: FAILED_RUN.agents[0]!, read: async () => ({ ...AGENT_READ, prompt: "Run the migration.", feed: [] }) } };

export const Unreadable: Story = { args: { read: async () => null } };
