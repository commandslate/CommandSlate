import type { Meta, StoryObj } from "@storybook/react-vite";

import { Progress } from "./Progress.tsx";

const meta = { title: "ui/Progress", component: Progress, args: { fraction: 0.4, label: "Downloading" } } satisfies Meta<typeof Progress>;
export default meta;

type Story = StoryObj<typeof meta>;

export const Part: Story = {};
export const UnknownEnd: Story = { args: { fraction: null } };
