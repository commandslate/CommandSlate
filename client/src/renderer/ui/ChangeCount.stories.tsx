import type { Meta, StoryObj } from "@storybook/react-vite";

import { ChangeCount } from "./ChangeCount.tsx";

const meta = {
  title: "UI/ChangeCount",
  component: ChangeCount,
  args: { added: 12, removed: 3 },
  argTypes: {
    added: { control: { type: "number", min: 0 } },
    removed: { control: { type: "number", min: 0 } },
  },
} satisfies Meta<typeof ChangeCount>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};

/** A side with nothing is left out. */
export const OnlyAdded: Story = { args: { added: 48, removed: 0 } };

export const OnlyRemoved: Story = { args: { added: 0, removed: 7 } };

/** Nothing changed: the count draws nothing at all. */
export const NoChanges: Story = { args: { added: 0, removed: 0 } };

export const Large: Story = { args: { added: 12840, removed: 9311 } };
