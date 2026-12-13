import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";

import { TurnStatus } from "./TurnStatus.tsx";

const TOOK = 4 * 60_000 + 54_000;
const ENDED = Date.now();

/** A turn that began [ago] before the story mounted, so its clock reads the same each time it opens. */
function StartedAgo(props: Omit<Parameters<typeof TurnStatus>[0], "since"> & { ago: number }) {
  const { ago, ...rest } = props;
  const [since] = useState(() => Date.now() - ago);
  return <TurnStatus {...rest} since={since} />;
}

const meta = {
  title: "Chat/TurnStatus",
  component: TurnStatus,
  decorators: [(Story) => <div style={{ maxWidth: 760 }}>{Story()}</div>],
  args: { working: true, tokens: 20_300, awaitingApproval: false },
  argTypes: {
    working: { control: "boolean" },
    since: { control: "date" },
    endedAt: { control: "date" },
    tokens: { control: "number" },
    awaitingApproval: { control: "boolean" },
    task: { control: "text" },
  },
} satisfies Meta<typeof TurnStatus>;

export default meta;
type Story = StoryObj<typeof meta>;

/** On a turn: a playful word that changes every few seconds, the time so far and the tokens down. It ticks each second. */
export const Working: Story = { render: (args) => <StartedAgo {...args} ago={TOOK} /> };

/** Just started: the word alone, then the seconds as they come. */
export const JustStarted: Story = { args: { tokens: undefined }, render: (args) => <StartedAgo {...args} ago={0} /> };

/** Waiting on a step, a command here: the agent works but spends no tokens, so the line names the step, with the time alone. */
export const WaitingOnACommand: Story = { args: { task: "Running npm test" }, render: (args) => <StartedAgo {...args} ago={TOOK} /> };

/** Any step it waits on, a screenshot of its page too. */
export const WaitingOnAScreenshot: Story = { args: { task: "Took a screenshot localhost:41000" }, render: (args) => <StartedAgo {...args} ago={TOOK} /> };

/** The agent waits on a tool approval. */
export const AwaitingApproval: Story = { args: { awaitingApproval: true }, render: (args) => <StartedAgo {...args} ago={TOOK} /> };

/** After the turn: how long it worked and its tokens, kept until the next one starts. */
export const Worked: Story = { args: { working: false, since: ENDED - TOOK, endedAt: ENDED } };

export const WorkedWithoutTokens: Story = { args: { working: false, since: ENDED - TOOK, endedAt: ENDED, tokens: undefined } };

/** A turn under a second leaves no line. */
export const TooShort: Story = { args: { working: false, since: ENDED - 400, endedAt: ENDED } };

/** No turn yet: nothing. */
export const NoTurn: Story = { args: { working: false, since: undefined } };
