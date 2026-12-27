import type { Meta, StoryObj } from "@storybook/react-vite";

import { PLAN, PLAN_DONE } from "../../../../.storybook/samples/liveWork.tsx";
import { TodoList } from "./TodoList.tsx";

/** The checklist an agent's plan draws, in a sub-agent's conversation and in the turn's work log. */
const meta = {
  title: "Chat/Work/TodoList",
  component: TodoList,
  args: { todos: PLAN, running: true },
  argTypes: { todos: { control: "object" }, running: { control: "boolean" }, window: { control: "number" } },
  decorators: [
    (Story) => (
      <div style={{ maxWidth: 560 }}>
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof TodoList>;

export default meta;
type Story = StoryObj<typeof meta>;

/** At work: the step it is on shimmers. */
export const Running: Story = {};

/** Settled: the step it was on stays marked, still. */
export const Idle: Story = { args: { running: false } };

/** Every step done. */
export const Done: Story = { args: { todos: PLAN_DONE, running: false } };

/** Longer than the window: the current step stays in sight and the count says the rest. */
export const Windowed: Story = { args: { window: 3 } };
