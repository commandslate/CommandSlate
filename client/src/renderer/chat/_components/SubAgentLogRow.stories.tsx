import type { Meta, StoryObj } from "@storybook/react-vite";
import { userEvent } from "storybook/test";

import type { ChatMessage } from "../../../engine/wire.ts";
import { ago, EXPLORER_FEED, toolCall } from "../../../../.storybook/samples/subAgents.tsx";
import { SubAgentLogRow, SubAgentThinkingRow } from "./SubAgentLogRow.tsx";

const [READ, GREP, THOUGHT, , RUNNING] = EXPLORER_FEED as [ChatMessage, ChatMessage, ChatMessage, ChatMessage, ChatMessage];

/** Clicks the row, as the operator opens it. */
const openRow = async ({ canvasElement }: { canvasElement: HTMLElement }) => userEvent.click(canvasElement.querySelector("button")!);

const FAILED = toolCall("row-failed", "Bash", "npm run migrate -- --dry-run", {
  at: ago(40),
  took: 6.1,
  failed: true,
  result: "error: column \"rate_limit\" of relation \"accounts\" contains null values",
});

const MCP = toolCall("row-mcp", "mcp__github__get_pull_request", "acme/acme-api#212", { at: ago(30), took: 0.9, result: "{\n  \"title\": \"Key the limiter on the account\",\n  \"state\": \"open\"\n}" });

const meta = {
  title: "Chat/SubAgent/SubAgentLogRow",
  component: SubAgentLogRow,
  args: { step: READ, agentRunning: true, dense: false },
  argTypes: {
    step: { control: "object" },
    agentRunning: { control: "boolean" },
    dense: { control: "boolean" },
  },
  decorators: [
    (Story) => (
      <div style={{ maxWidth: 560 }}>
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof SubAgentLogRow>;

export default meta;
type Story = StoryObj<typeof meta>;

/** A finished read: a tick, the file and how long it took. */
export const Passed: Story = {};

/** Opened: what the tool returned. */
export const Opened: Story = { play: openRow };

/** Still running while the agent works: a spinner. */
export const Running: Story = { args: { step: RUNNING } };

/** No result, and the agent has stopped: a dash. */
export const NeverFinished: Story = { args: { step: RUNNING, agentRunning: false } };

export const Failed: Story = { args: { step: FAILED } };

export const FailedOpened: Story = { args: { step: FAILED }, play: openRow };

/** An MCP tool, named without its server. */
export const McpTool: Story = { args: { step: MCP } };

/** The closed card's tree: no time, nothing to open. */
export const Dense: Story = { args: { step: GREP, dense: true } };

/** The agent's reasoning, as one dim line. */
export const Thinking: Story = {
  parameters: { controls: { disable: true } },
  render: () => <SubAgentThinkingRow text={THOUGHT.text} />,
};

/** The reasoning opened in full. */
export const ThinkingOpened: Story = { ...Thinking, play: openRow };
