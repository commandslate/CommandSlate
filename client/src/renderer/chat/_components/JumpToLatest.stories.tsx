import type { Meta, StoryObj } from "@storybook/react-vite";
import { fn } from "storybook/test";

import { JumpToLatest } from "./JumpToLatest.tsx";

const meta = {
  title: "Chat/JumpToLatest",
  component: JumpToLatest,
  // It floats over the foot of the timeline, so it needs a box to sit in.
  decorators: [
    (Story) => (
      <div style={{ position: "relative", height: 160, maxWidth: 760, border: "1px dashed var(--cs-border)", borderRadius: 8 }}>
        {Story()}
      </div>
    ),
  ],
  args: { onClick: fn() },
} satisfies Meta<typeof JumpToLatest>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Shown once the timeline is scrolled away from the latest message. */
export const Default: Story = {};
