import type { Meta, StoryObj } from "@storybook/react-vite";
import { userEvent } from "storybook/test";

import { mocked } from "../../../.storybook/mocks/index.ts";
import { BOARD, READY, RESOURCES } from "../../../.storybook/mocks/sampleBoard.ts";
import { ResourceSegment } from "./ResourceSegment.tsx";

const open = async ({ canvasElement }: { canvasElement: HTMLElement }) => {
  const trigger = canvasElement.querySelector<HTMLButtonElement>('[data-action="resources"]');
  if (trigger) await userEvent.click(trigger);
};

const meta = {
  title: "Resources/ResourceSegment",
  component: ResourceSegment,
  // The engine answers every two-second read with the same sample figures.
  parameters: mocked({ store: BOARD, bridge: { ask: { resources: () => RESOURCES } } }),
  // At the bar's right, where the viewer opens up and to the left.
  decorators: [
    (Story) => (
      <div style={{ height: 540, display: "flex", alignItems: "flex-end", justifyContent: "flex-end", padding: 8 }}>
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof ResourceSegment>;

export default meta;
type Story = StoryObj<typeof meta>;

/** CPU and memory for the app and what it runs. */
export const Default: Story = {};

/** The viewer, opened by a click. */
export const Open: Story = { play: open };

/** The engine's first read has no CPU baseline, so the segment waits with no figures. */
export const Measuring: Story = { parameters: mocked({ bridge: { ask: { resources: () => ({ ...RESOURCES, measuring: true }) } } }) };

/** Measuring, open: the viewer says so. */
export const MeasuringOpen: Story = { parameters: Measuring.parameters, play: open };

/** An engine without the resource reader (no res1): the segment stays without figures. */
export const NoCapability: Story = { parameters: mocked({ store: { status: { ...READY, capabilities: [] } } }) };
