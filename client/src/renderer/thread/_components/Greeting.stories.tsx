import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect } from "storybook/test";

import { Greeting } from "./Greeting.tsx";

/**
 * An empty thread's welcome over its composer: the time of day, then what to
 * make, naming the project when the thread has one.
 */
const meta = {
  title: "Thread/Greeting",
  component: Greeting,
  decorators: [
    (Story) => (
      <div style={{ height: 520 }}>
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof Greeting>;
export default meta;
type Story = StoryObj<typeof meta>;

/** A thread with no project, in the evening. */
export const Evening: Story = {
  args: { hour: 20 },
  play: async ({ canvasElement }) => {
    await expect(canvasElement).toHaveTextContent("Good evening");
    await expect(canvasElement).toHaveTextContent("What do you want to make?");
  },
};

/** A project's thread, in the morning: the project is named. */
export const MorningInProject: Story = {
  args: { hour: 9, project: "Acme" },
  play: async ({ canvasElement }) => {
    await expect(canvasElement).toHaveTextContent("Good morning");
    await expect(canvasElement).toHaveTextContent("What do you want to make in Acme?");
  },
};

/** After noon. */
export const Afternoon: Story = { args: { hour: 14 } };
