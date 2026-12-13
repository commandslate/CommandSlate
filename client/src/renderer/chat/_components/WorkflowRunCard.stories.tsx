import type { Meta, StoryObj } from "@storybook/react-vite";
import { action } from "storybook/actions";

import { FAILED_RUN, FINISHED_RUN, LAUNCHING_STEP, REVIEW_RUN, STARTING_RUN, STOPPED_RUN, workflowStep } from "../../../../.storybook/samples/workflows.ts";
import { WorkflowRunCard } from "./WorkflowRunCard.tsx";

const meta = {
  title: "Chat/Workflow/WorkflowRunCard",
  component: WorkflowRunCard,
  args: { step: workflowStep(REVIEW_RUN), run: REVIEW_RUN, onOpen: action("open") },
  decorators: [
    (Story) => (
      <div style={{ maxWidth: 680 }}>
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof WorkflowRunCard>;

export default meta;
type Story = StoryObj<typeof meta>;

/** At work: its phase, agent count and time, one square per agent. */
export const Running: Story = {};

/** Launched, with nothing reported yet. */
export const Starting: Story = { args: { step: workflowStep(STARTING_RUN), run: STARTING_RUN } };

/** The call before the engine has a run for it. */
export const Launching: Story = { args: { step: LAUNCHING_STEP, run: undefined } };

/** Done: the first line of its result. */
export const Finished: Story = { args: { step: workflowStep(FINISHED_RUN), run: FINISHED_RUN } };

export const Failed: Story = { args: { step: workflowStep(FAILED_RUN), run: FAILED_RUN } };

export const Stopped: Story = { args: { step: workflowStep(STOPPED_RUN), run: STOPPED_RUN } };

/** Where a chat has no deck to open it in. */
export const NoDeck: Story = { args: { onOpen: undefined } };
