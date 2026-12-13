import type { Meta, StoryObj } from "@storybook/react-vite";

import { ForkContext, type Forking } from "../_lib/fork.ts";
import { ForkAction } from "./ForkAction.tsx";

const forking = (more: Partial<Forking> = {}): Forking => ({ runningTurn: null, fork: async () => undefined, ...more });

/** Fork from here, beside the operator's own message. Click it for the menu. */
const meta = {
  title: "Chat/ForkAction",
  component: ForkAction,
  args: { turnId: "u-3" },
  decorators: [
    (Story, context) => (
      <ForkContext.Provider value={(context.parameters.forking as Forking | null | undefined) ?? forking()}>
        <div style={{ display: "flex", justifyContent: "flex-end", maxWidth: 760, paddingTop: 140 }}>{Story()}</div>
      </ForkContext.Provider>
    ),
  ],
} satisfies Meta<typeof ForkAction>;

export default meta;
type Story = StoryObj<typeof meta>;

/** A finished turn: the menu says what a fork is, then offers it. */
export const Default: Story = {};

/** The turn this message began is still running: the menu says why it cannot be forked yet. */
export const TurnRunning: Story = { parameters: { forking: forking({ runningTurn: "u-3" }) } };
