import type { Meta, StoryObj } from "@storybook/react-vite";

import { l10n } from "../l10n.ts";
import { Count } from "./Count.tsx";
import { Eyebrow } from "./Eyebrow.tsx";

const meta = {
  title: "UI/Count",
  component: Count,
  args: { value: 3 },
  argTypes: { value: { control: { type: "number", min: 0 } } },
} satisfies Meta<typeof Count>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};

export const Zero: Story = { args: { value: 0 } };

export const Large: Story = { args: { value: 1284 } };

/** As it sits, beside a section's label. */
export const BesideALabel: Story = {
  render: (args) => (
    <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
      <Eyebrow>{l10n.worktreesButton}</Eyebrow>
      <Count {...args} />
    </div>
  ),
};
