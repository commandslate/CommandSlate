import type { Meta, StoryObj } from "@storybook/react-vite";
import { fn } from "storybook/test";

import { addFrame, defaultFrames } from "../_lib/sizes.ts";
import { SizesToolbar } from "./SizesToolbar.tsx";

/** Refuses as the Browser does: a size it cannot read, or a full canvas. */
const onAdd = (size: string) => {
  const added = addFrame(defaultFrames(), size);
  return "error" in added ? added.error : null;
};

const meta = {
  title: "Browser/SizesToolbar",
  component: SizesToolbar,
  args: {
    zoom: 0.32,
    count: 4,
    scrollSync: false,
    onZoomIn: fn(),
    onZoomOut: fn(),
    onFit: fn(),
    onScrollSync: fn(),
    onAdd: fn(onAdd),
  },
  argTypes: {
    zoom: { control: { type: "range", min: 0.05, max: 2, step: 0.01 } },
    count: { control: { type: "range", min: 1, max: 6, step: 1 } },
    scrollSync: { control: "boolean" },
  },
  decorators: [
    (Story) => (
      <div style={{ width: 640, background: "var(--cs-surface)" }}>
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof SizesToolbar>;

export default meta;
type Story = StoryObj<typeof meta>;

/** The four default sizes, fitted to the panel. Type a size like 1000x700 and press Enter; "watch" is refused. */
export const Default: Story = {};

/** Scroll together on: the pages scroll as one, each to the same share of its length. */
export const ScrollTogether: Story = { args: { scrollSync: true } };

/** Six sizes: adding is off until one is removed. */
export const Full: Story = { args: { count: 6 } };

/** A narrow deck column: the toolbar clips rather than wraps. */
export const Narrow: Story = {
  decorators: [
    (Story) => (
      <div style={{ width: 300 }}>
        <Story />
      </div>
    ),
  ],
};
