import type { Meta, StoryObj } from "@storybook/react-vite";
import { fn } from "storybook/test";

import { LABEL_HEIGHT } from "../_lib/sizes.ts";
import { SizeFrame } from "./SizeFrame.tsx";
import { SIZES_STORY_PAGE } from "./sizesStoryPage.ts";

const phone = { id: "frame-1", size: "phone", width: 390, height: 844, x: 0, y: LABEL_HEIGHT };

const meta = {
  title: "Browser/SizeFrame",
  component: SizeFrame,
  args: {
    frame: phone,
    zoom: 0.5,
    onRemove: fn(),
    children: <iframe title="phone" srcDoc={SIZES_STORY_PAGE} />,
  },
  argTypes: {
    zoom: { control: { type: "range", min: 0.1, max: 1, step: 0.05 } },
    paused: { control: "boolean" },
    loading: { control: "boolean" },
  },
  decorators: [
    (Story, { args }) => (
      <div style={{ position: "relative", height: 520, padding: 24, background: "var(--cs-bg-deep)", overflow: "hidden" }}>
        <div style={{ position: "absolute", top: 24, left: 24, transform: `scale(${args.zoom})`, transformOrigin: "0 0" }}>
          <Story />
        </div>
      </div>
    ),
  ],
} satisfies Meta<typeof SizeFrame>;

export default meta;
type Story = StoryObj<typeof meta>;

/** A phone frame at half size: the label stays at screen size, the page lays out at 390 CSS pixels. */
export const Default: Story = {};

/** Its page on its way in: the size's name takes the accent. */
export const Loading: Story = { args: { loading: true } };

/** Panned out of view: the page is frozen, and the label says so. */
export const Paused: Story = { args: { paused: true } };

/** The page did not load: the reason sits across the bottom of the frame. */
export const Failed: Story = { args: { failure: "ERR_CONNECTION_REFUSED" } };

/** The last frame on the canvas: no remove button. */
export const LastFrame: Story = { args: { onRemove: undefined } };

/** A wide custom size far out: the label is still readable. */
export const WideFarOut: Story = { args: { zoom: 0.15, frame: { id: "frame-2", size: "1920x1080", width: 1920, height: 1080, x: 0, y: LABEL_HEIGHT } } };
