import type { Meta, StoryObj } from "@storybook/react-vite";

import { REVIEW_RUN, WIDE_RUN } from "../../../../.storybook/samples/workflows.ts";
import { DotStrip } from "./DotStrip.tsx";

const meta = {
  title: "Workflows/DotStrip",
  component: DotStrip,
  args: { agents: REVIEW_RUN.agents, settled: false },
} satisfies Meta<typeof DotStrip>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Done, running, queued: one square each. */
export const Mixed: Story = {};

export const Many: Story = { args: { agents: WIDE_RUN.agents } };

/** The run ended: an agent still running reads as queued. */
export const Settled: Story = { args: { settled: true } };

export const NoAgents: Story = { args: { agents: [] } };
