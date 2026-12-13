import type { Meta, StoryObj } from "@storybook/react-vite";

import { WorkingSpheres } from "./WorkingSpheres.tsx";

const meta = {
  title: "Chat/WorkingSpheres",
  component: WorkingSpheres,
  argTypes: { size: { control: "number" } },
} satisfies Meta<typeof WorkingSpheres>;

export default meta;
type Story = StoryObj<typeof meta>;

/** As the turn status line shows it. */
export const Default: Story = {};

/** Large, to read the motion. */
export const Large: Story = { args: { size: 96 } };
