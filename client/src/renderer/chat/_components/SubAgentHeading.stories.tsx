import type { Meta, StoryObj } from "@storybook/react-vite";

import { l10n } from "../../l10n.ts";
import { SubAgentHeading } from "./SubAgentHeading.tsx";

const meta = {
  title: "Chat/SubAgent/SubAgentHeading",
  component: SubAgentHeading,
  args: { name: "Explore", description: "Find where rate limits are read", word: l10n.subAgentWorking, state: "working", tools: 5, elapsed: "1m 35s", lines: 1 },
  argTypes: {
    state: { control: "select", options: ["working", "done", "error", "idle"] },
    word: { control: "text" },
    tools: { control: { type: "number", min: 0 } },
    lines: { control: { type: "number", min: 1, max: 3 } },
  },
  decorators: [
    (Story) => (
      <div style={{ maxWidth: 560 }}>
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof SubAgentHeading>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Working: Story = {};

export const Finished: Story = { args: { name: "code-reviewer", description: "Review the retry change", word: l10n.subAgentFinished, state: "done", tools: 4, elapsed: "3m 00s" } };

export const Failed: Story = { args: { name: "general-purpose", description: "Dry-run the limits migration", word: l10n.subAgentFailed, state: "error", tools: 2, elapsed: "25s" } };

/** Quiet a while: the word says for how long. */
export const NoRecentOutput: Story = { args: { word: l10n.subAgentNoRecentOutput(3), tools: 12, elapsed: "7m 00s" } };

/** Just started: no calls and no time yet. */
export const NoFacts: Story = { args: { description: undefined, tools: 0, elapsed: undefined } };

/** A long job cut to one line, as a closed card shows it. */
export const LongDescription: Story = {
  args: { description: "Trace every request path through the API gateway, the limiter and the three services behind it, and list where each one decides which bucket applies" },
};

/** The same, given three lines, as an opened card shows it. */
export const LongDescriptionOpen: Story = { args: { ...LongDescription.args, lines: 3 } };
