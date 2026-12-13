import type { Meta, StoryObj } from "@storybook/react-vite";

import { EXPLORER, LONG_FEED, MIGRATOR, REVIEWER } from "../../../../.storybook/samples/subAgents.tsx";
import { splitAnswer } from "../_lib/subAgents.ts";
import { SubAgentOutput } from "./SubAgentOutput.tsx";

const review = splitAnswer(REVIEWER);
const migration = splitAnswer(MIGRATOR);

const meta = {
  title: "Chat/SubAgent/SubAgentOutput",
  component: SubAgentOutput,
  args: { brief: EXPLORER.prompt, feed: EXPLORER.feed, running: true, failed: false },
  argTypes: {
    brief: { control: "text" },
    result: { control: "text" },
    feed: { control: "object" },
    running: { control: "boolean" },
    failed: { control: "boolean" },
  },
  decorators: [
    (Story) => (
      <div style={{ maxWidth: 640 }}>
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof SubAgentOutput>;

export default meta;
type Story = StoryObj<typeof meta>;

/** At work: its brief, then its log as it grows. */
export const Running: Story = {};

/** Done: the answer it gave, as its own section. */
export const Finished: Story = { args: { brief: REVIEWER.prompt, feed: review.feed, result: review.result, running: false } };

/** Failed: the answer marked as the failure. */
export const Failed: Story = { args: { brief: MIGRATOR.prompt, feed: migration.feed, result: migration.result, running: false, failed: true } };

/** Started, with nothing in its log yet. */
export const Waiting: Story = { args: { feed: [] } };

/** Settled with no log: says so. */
export const NoOutput: Story = { args: { brief: undefined, feed: [], running: false } };

/** More than the log shows at once: the earlier steps wait behind a link. */
export const LongLog: Story = { args: { feed: LONG_FEED } };

/** A brief longer than three lines: the rest behind Show full brief. */
export const LongBrief: Story = {
  args: {
    brief: [
      "Map every place the API decides which rate limit applies to a request.",
      "Start at the gateway, follow the request through the limiter middleware, and into each of the three services behind it.",
      "For each, list the file and the function, the key it buckets on, and the limit that bucket has.",
      "Say which bucket a signed-in user lands in and why, and whether that differs between services.",
      "Do not change any code; this is a read-only investigation, and the result goes into the design doc.",
    ].join(" "),
  },
};
