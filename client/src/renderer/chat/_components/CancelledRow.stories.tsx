import type { Meta, StoryObj } from "@storybook/react-vite";

import { CancelledRow } from "./CancelledRow.tsx";

const meta = {
  title: "Chat/CancelledRow",
  component: CancelledRow,
  decorators: [(Story) => <div style={{ maxWidth: 760 }}>{Story()}</div>],
} satisfies Meta<typeof CancelledRow>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Where a turn the operator stopped ends. */
export const Default: Story = {};
