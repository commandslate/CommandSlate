import type { Meta, StoryObj } from "@storybook/react-vite";
import { fn } from "storybook/test";

import { SnoozeDialog } from "./SnoozeDialog.tsx";

/** When to bring a snoozed thread back (shelf1): the usual times, or one picked. */
const meta = {
  title: "Sidebar/SnoozeDialog",
  component: SnoozeDialog,
  args: { title: "Rebuild the checkout flow", subThreads: 0, onSnooze: fn(), onClose: fn() },
} satisfies Meta<typeof SnoozeDialog>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};

/** A coordinator: its sub-threads go with it. */
export const Coordinator: Story = { args: { subThreads: 6 } };
