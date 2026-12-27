import type { Meta, StoryObj } from "@storybook/react-vite";

import { ReplyBar } from "./ReplyBar.tsx";

const meta = { title: "Phone/ReplyBar", component: ReplyBar, args: { working: false, away: false, onSend: async () => true, onStop: async () => true } } satisfies Meta<typeof ReplyBar>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Idle: Story = {};
export const Working: Story = { args: { working: true } };
export const Away: Story = { args: { away: true } };
