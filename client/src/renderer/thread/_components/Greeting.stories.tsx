import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect } from "storybook/test";

import { Greeting } from "./Greeting.tsx";

/**
 * The greeting shows the time of day and the optional project name.
 */
const meta = {
  title: "Thread/Greeting",
  component: Greeting,
  args: { christmas: false },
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
    await expect(canvasElement).toHaveTextContent(/^Good evening$/);
  },
};

/** A project's thread, in the morning: the project is named. */
export const MorningInProject: Story = {
  args: { hour: 9, project: "Acme" },
  play: async ({ canvas }) => {
    await expect(canvas.getByText("Good morning")).toBeVisible();
    await expect(canvas.getByText("Acme")).toBeVisible();
  },
};

/** After noon. */
export const Afternoon: Story = { args: { hour: 14 } };

export const Christmas: Story = { args: { hour: 20, christmas: true } };
