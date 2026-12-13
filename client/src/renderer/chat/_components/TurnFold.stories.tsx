import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import { fn } from "storybook/test";

import { RoutineSteps, TurnFold } from "./TurnFold.tsx";

/** A fold that opens and closes on its own click, as the timeline keeps it. */
function Toggling(props: Omit<Parameters<typeof TurnFold>[0], "open" | "onToggle">) {
  const [open, setOpen] = useState(false);
  return <TurnFold {...props} open={open} onToggle={() => setOpen(!open)} />;
}

function ToggleRoutine(props: { count: number }) {
  const [shown, setShown] = useState(false);
  return <RoutineSteps count={props.count} shown={shown} onToggle={() => setShown(!shown)} />;
}

const meta = {
  title: "Chat/TurnFold",
  component: TurnFold,
  decorators: [(Story) => <div style={{ maxWidth: 760 }}>{Story()}</div>],
  args: { steps: 14, worked: 3 * 60_000 + 12_000, live: false, open: false, onToggle: fn() },
  argTypes: { steps: { control: { type: "number", min: 1 } }, worked: { control: "number" }, live: { control: "boolean" }, hidden: { control: "boolean" }, open: { control: "boolean" } },
} satisfies Meta<typeof TurnFold>;

export default meta;
type Story = StoryObj<typeof meta>;

/** A finished turn's work folded: how long, and how many steps. */
export const Worked: Story = {};

export const Open: Story = { args: { open: true } };

/** A turn whose time is not known says only its steps. */
export const NoTime: Story = { args: { worked: undefined } };

/** The live turn's count, shimmering. */
export const Live: Story = { args: { live: true, worked: undefined, steps: 6 } };

/** Live, running a command: the row reads it in place of a row of its own. */
export const LiveRunning: Story = {
  args: { live: true, worked: undefined, steps: 6, activity: { kind: "step", step: { id: "s1", seq: 1, kind: "tool", tool: "Bash", text: "Ran a command", detail: "npm test", at: 0 } } },
};

/** Live, reasoning: a moving label on the row, never a block that goes again. */
export const LiveThinking: Story = { args: { live: true, worked: undefined, steps: 6, activity: { kind: "thinking" } } };

/** Hide successful, live: what runs, beside the count left out. */
export const HiddenLiveRunning: Story = { args: { ...LiveRunning.args, hidden: true, steps: 4 } };

export const OneStep: Story = { args: { steps: 1, worked: 4_000 } };

/** Click it to open and close it. */
export const Interactive: Story = { render: (args) => <Toggling steps={args.steps} worked={args.worked} live={args.live} hidden={args.hidden} /> };

/** Hide successful: the row counts the steps left out beside the ones that failed or still run. */
export const Hidden: Story = { args: { hidden: true, steps: 12, worked: undefined } };

/** Opened, it offers to put them away again. */
export const HiddenOpen: Story = { args: { ...Hidden.args, open: true } };

export const HiddenOneStep: Story = { args: { ...Hidden.args, steps: 1 } };

/** The live turn's hidden count, shimmering while it can still grow. */
export const HiddenLive: Story = { args: { ...Hidden.args, live: true, steps: 4 } };

/** The hidden-count row, opening and closing on a click. */
export const HiddenInteractive: Story = { args: Hidden.args, render: (args) => <Toggling steps={args.steps} live={args.live} hidden /> };

/** Inside an open fold: the reads and searches behind one row, shown or hidden on a click. */
export const Routine: Story = {
  parameters: { controls: { disable: true } },
  render: () => <ToggleRoutine count={9} />,
};
