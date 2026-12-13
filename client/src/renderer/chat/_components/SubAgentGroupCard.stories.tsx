import type { Meta, StoryObj } from "@storybook/react-vite";
import { userEvent } from "storybook/test";

import { ABORTED, EXPLORER, MIGRATOR, QUIET, REVIEWER, spawnStep, UNSTREAMED, withSubAgents } from "../../../../.storybook/samples/subAgents.tsx";
import { SubAgentGroupCard } from "./SubAgentGroupCard.tsx";

const meta = {
  title: "Chat/SubAgent/SubAgentGroupCard",
  component: SubAgentGroupCard,
  args: { steps: [EXPLORER, REVIEWER, QUIET].map((a) => spawnStep(a)) },
  argTypes: { steps: { control: "object" } },
  decorators: [
    (Story) => (
      <div style={{ maxWidth: 680 }}>
        <Story />
      </div>
    ),
    withSubAgents([EXPLORER, REVIEWER, MIGRATOR, QUIET, UNSTREAMED, ABORTED]),
  ],
} satisfies Meta<typeof SubAgentGroupCard>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Some still working: how many and for how long, and a line per agent. */
export const SomeWorking: Story = {};

/** Opened: each agent's own card. */
export const Opened: Story = {
  play: async ({ canvasElement }) => userEvent.click(canvasElement.querySelector('[data-action="sub-agent-group-toggle"]')!),
};

/** None working and none failed: one finished with its answer's first line, one stopped. */
export const AllFinished: Story = { args: { steps: [REVIEWER, ABORTED].map((a) => spawnStep(a)) } };

/** One failed, none working: the header says how many failed. */
export const OneFailed: Story = { args: { steps: [REVIEWER, MIGRATOR].map((a) => spawnStep(a)) } };

/** Several, one of them streaming nothing of what it does. */
export const Many: Story = { args: { steps: [EXPLORER, QUIET, UNSTREAMED, REVIEWER, MIGRATOR, ABORTED].map((a) => spawnStep(a)) } };

/** Agents the engine no longer keeps: their steps' results stand in, and the lines do not open. */
export const WithoutAgents: Story = {
  args: {
    steps: [
      { ...spawnStep(REVIEWER), id: "m-gone-1", result: "No issues in the retry change." },
      { ...spawnStep(MIGRATOR), id: "m-gone-2", result: "The dry-run failed on a NOT NULL column.", resultIsError: true },
    ],
  },
};
