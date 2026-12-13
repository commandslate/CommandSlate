import type { Meta, StoryObj } from "@storybook/react-vite";
import { action } from "storybook/actions";

import { FAILED_RUN, FINISHED_RUN, REVIEW_RUN, STARTING_RUN, STOPPED_RUN } from "../../../../.storybook/samples/workflows.ts";
import { RunCard } from "./RunCard.tsx";

const meta = {
  title: "Workflows/RunCard",
  component: RunCard,
  args: { run: REVIEW_RUN, focused: false, isOpen: (phase: string): boolean => phase === "Verify", onToggle: action("toggle"), onOpenAgent: action("openAgent"), onStop: action("stop") },
  decorators: [
    (Story) => (
      <div style={{ maxWidth: 420 }}>
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof RunCard>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Working: Stop, its phases (one not reached yet) and its log. */
export const Running: Story = {};

export const Focused: Story = { args: { focused: true } };

export const Starting: Story = { args: { run: STARTING_RUN } };

/** Settled: its result drawn as UI. */
export const Finished: Story = { args: { run: FINISHED_RUN, isOpen: () => false } };

export const Failed: Story = { args: { run: FAILED_RUN, isOpen: () => true } };

export const Stopped: Story = { args: { run: STOPPED_RUN, isOpen: () => true } };
