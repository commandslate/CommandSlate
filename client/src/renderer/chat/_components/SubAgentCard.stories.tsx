import type { Meta, StoryObj } from "@storybook/react-vite";
import { userEvent } from "storybook/test";

import type { ChatSubAgent } from "../../../engine/wire.ts";
import { ABORTED, EXPLORER, MIGRATOR, QUIET, REVIEWER, spawnStep, subAgent, UNSTREAMED, withSubAgents } from "../../../../.storybook/samples/subAgents.tsx";
import { SubAgentCard } from "./SubAgentCard.tsx";

const AGENTS = [EXPLORER, REVIEWER, MIGRATOR, QUIET, UNSTREAMED, ABORTED];

/** Starting, no calls yet and no plan. */
const STARTING: ChatSubAgent = subAgent({ id: "agent-starting", messageId: "m-task-starting", name: "Explore", description: "Read the limiter's tests", status: "running", startedAt: Date.now() - 3000 });
/** A plan longer than the card shows: the window keeps the current step in sight. */
const PLANNER: ChatSubAgent = {
  ...EXPLORER,
  id: "agent-planner",
  messageId: "m-task-planner",
  todos: ["Read the gateway config", "Trace the limiter middleware", "Check acme-web's server routes", "Check acme-mobile's sync endpoint", "Check billing", "Compare the buckets", "Write up the findings"].map(
    (text, i) => ({ text, status: i < 3 ? "completed" : i === 3 ? "inProgress" : "pending" }),
  ),
};

/** A slash command Claude Code runs in a fork: no call started it, and its tokens are counted as it works. */
const SLASH_COMMAND: ChatSubAgent = subAgent({
  id: "forked-task-a1b2c3",
  messageId: "m-task-slash",
  name: "general-purpose",
  description: "/code-review",
  prompt: "You are reviewing for recall at high effort: catch every real bug a careful reviewer would.",
  model: "claude-opus-5-5",
  status: "running",
  startedAt: Date.now() - 95_000,
  lastOutputAt: Date.now() - 2000,
  lastActivity: "Bash git diff main...HEAD",
  toolCalls: 9,
  tokens: 1_284_000,
});

const meta = {
  title: "Chat/SubAgent/SubAgentCard",
  component: SubAgentCard,
  args: { step: spawnStep(EXPLORER), grouped: false },
  argTypes: { step: { control: "object" }, grouped: { control: "boolean" } },
  decorators: [
    (Story) => (
      <div style={{ maxWidth: 680 }}>
        <Story />
      </div>
    ),
    withSubAgents([...AGENTS, STARTING, PLANNER, SLASH_COMMAND]),
  ],
} satisfies Meta<typeof SubAgentCard>;

export default meta;
type Story = StoryObj<typeof meta>;

const toggle = async ({ canvasElement }: { canvasElement: HTMLElement }) => userEvent.click(canvasElement.querySelector('[data-action="sub-agent-toggle"]')!);

/** At work: its plan, then its last few calls under the header. */
export const Running: Story = {};

/** Opened: the brief, the whole log, and the answer once there is one. */
export const RunningOpened: Story = { play: toggle };

/** Done: the first lines of its answer. */
export const Finished: Story = { args: { step: spawnStep(REVIEWER) } };

export const FinishedOpened: Story = { args: { step: spawnStep(REVIEWER) }, play: toggle };

export const Failed: Story = { args: { step: spawnStep(MIGRATOR) } };

/** Working but quiet for minutes: says so rather than calling it stalled. */
export const NoRecentOutput: Story = { args: { step: spawnStep(QUIET) } };

/** Its harness streams nothing of what it does. */
export const OutputUnavailable: Story = { args: { step: spawnStep(UNSTREAMED) } };

export const Stopped: Story = { args: { step: spawnStep(ABORTED) } };

/** Just started: waiting for its first call. */
export const Starting: Story = { args: { step: spawnStep(STARTING) } };

/** `/code-review` at work: what it is doing, with its tokens and time counting at the right. */
export const SlashCommand: Story = { args: { step: spawnStep(SLASH_COMMAND) } };

/** A long plan: five steps around the current one. */
export const LongPlan: Story = { args: { step: spawnStep(PLANNER) } };

/** One the engine no longer keeps: the step's own result stands in. */
export const WithoutAgent: Story = {
  args: { step: { ...spawnStep(REVIEWER), id: "m-task-forgotten", result: "The retry change is correct; the cap could be lower." } },
};

/** In a group card: no status dot of its own. */
export const Grouped: Story = { args: { grouped: true } };
