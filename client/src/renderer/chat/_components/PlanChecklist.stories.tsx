import type { Meta, StoryObj } from "@storybook/react-vite";

import { PLAN, PLAN_DONE, planStep, workingOn } from "../../../../.storybook/samples/liveWork.tsx";
import { mocked } from "../../../../.storybook/mocks/index.ts";
import { PlanChecklist } from "./PlanChecklist.tsx";

/** The agent's own plan in the turn's work log, from Claude's TodoWrite or task tools, Codex's plan or Grok's. */
const meta = {
  title: "Chat/Work/PlanChecklist",
  component: PlanChecklist,
  args: { step: planStep(PLAN) },
  argTypes: { step: { control: "object" } },
  parameters: mocked({ store: workingOn(planStep(PLAN)) }),
  decorators: [
    (Story) => (
      <div style={{ maxWidth: 680 }}>
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof PlanChecklist>;

export default meta;
type Story = StoryObj<typeof meta>;

/** The turn is on it: the step the agent is on shimmers. */
export const Working: Story = {};

/** The turn ended part way: the plan stays as it was left. */
export const Settled: Story = { parameters: mocked({ store: workingOn(planStep(PLAN), false) }) };

/** Every step done. */
export const Done: Story = { args: { step: planStep(PLAN_DONE) }, parameters: mocked({ store: workingOn(planStep(PLAN_DONE), false) }) };

/** One task. */
export const OneTask: Story = { args: { step: planStep([{ text: "Fix the failing test", status: "inProgress" }]) } };

/** A plan the agent emptied: the plain step it came in on. */
export const Emptied: Story = { args: { step: planStep([]) } };
