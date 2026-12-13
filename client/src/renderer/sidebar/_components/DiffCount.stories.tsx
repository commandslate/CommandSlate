import type { Meta, StoryObj } from "@storybook/react-vite";

import { DiffCount } from "./DiffCount.tsx";

/** The lines a thread's commits add and remove: whole up to 9,999, then `26k`, then `3M`, rounded down. */
const meta = {
  title: "Sidebar/DiffCount",
  component: DiffCount,
  args: { added: 248, deleted: 31 },
  argTypes: { added: { control: { type: "number", min: 0 } }, deleted: { control: { type: "number", min: 0 } } },
} satisfies Meta<typeof DiffCount>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};

/** Only added lines; the removed side reads 0. */
export const AddedOnly: Story = { args: { added: 1200, deleted: 0 } };

/** The last whole number before it shortens. */
export const JustUnderShortening: Story = { args: { added: 9_999, deleted: 9_999 } };

export const Thousands: Story = { args: { added: 26_480, deleted: 10_001 } };

export const Millions: Story = { args: { added: 3_204_115, deleted: 1_999_999 } };

export const BothThemes: Story = {
  parameters: { layout: "fullscreen", controls: { disable: true } },
  globals: { theme: "side-by-side" },
  render: () => (
    <div style={{ display: "grid", gap: 8, justifyItems: "start" }}>
      <DiffCount added={248} deleted={31} />
      <DiffCount added={26_480} deleted={10_001} />
      <DiffCount added={3_204_115} deleted={0} />
    </div>
  ),
};
