import type { Meta, StoryObj } from "@storybook/react-vite";
import { userEvent } from "storybook/test";

import { ABORTED, EXPLORER, MIGRATOR, QUIET, REVIEWER, spawnStep, subAgent, UNSTREAMED, withSubAgents } from "../../../../.storybook/samples/subAgents.tsx";
import { SubAgentLine, SubAgentLines, SubAgentsAtWork } from "./SubAgentLine.tsx";

/** Just started: no call yet. */
const STARTING = subAgent({ id: "agent-starting", messageId: "m-task-starting", name: "Explore", description: "Read the limiter's tests", status: "running", startedAt: Date.now() - 3000 });
/** What it was asked is longer than its share of the line. */
const WORDY = { ...EXPLORER, id: "agent-wordy", messageId: "m-task-wordy", description: "Find every place the API decides which rate limit applies to a request, and say which bucket a signed-in user lands in" };

const meta = {
  title: "Chat/SubAgent/SubAgentLine",
  component: SubAgentLine,
  args: { step: spawnStep(EXPLORER), agent: EXPLORER },
  argTypes: { step: { control: "object" }, agent: { control: "object" } },
  decorators: [
    (Story) => (
      <div style={{ maxWidth: 760 }}>
        <Story />
      </div>
    ),
    withSubAgents([EXPLORER, REVIEWER, MIGRATOR, QUIET, UNSTREAMED, ABORTED, STARTING, WORDY]),
  ],
} satisfies Meta<typeof SubAgentLine>;

export default meta;
type Story = StoryObj<typeof meta>;

/** At work: the step of its plan it is on. */
export const Running: Story = {};

/** Done: how its answer begins. */
export const Finished: Story = { args: { step: spawnStep(REVIEWER), agent: REVIEWER } };

export const Failed: Story = { args: { step: spawnStep(MIGRATOR), agent: MIGRATOR } };

export const Stopped: Story = { args: { step: spawnStep(ABORTED), agent: ABORTED } };

export const Starting: Story = { args: { step: spawnStep(STARTING), agent: STARTING } };

/** A long ask leaves room for what it is doing. */
export const LongAsk: Story = { args: { step: spawnStep(WORDY), agent: WORDY } };

/** One the engine no longer keeps has no conversation to open: its result opens under its line. */
export const WithoutAgent: Story = {
  args: { step: { ...spawnStep(REVIEWER), id: "m-task-forgotten", result: "The retry change is correct; the cap could be lower." }, agent: undefined },
  play: async ({ canvasElement }) => userEvent.click(canvasElement.querySelector('[data-action="sub-agent-open"]')!),
};

/** A turn's agents, in each state one can be in. */
export const Several: Story = {
  render: () => <SubAgentLines steps={[EXPLORER, REVIEWER, MIGRATOR, QUIET, UNSTREAMED, ABORTED, STARTING].map((a) => spawnStep(a))} />,
};

/** How many still work, at the end of the chat. */
export const AtWork: Story = { render: () => <SubAgentsAtWork /> };
