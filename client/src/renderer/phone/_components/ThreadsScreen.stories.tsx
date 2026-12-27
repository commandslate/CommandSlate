import type { Meta, StoryObj } from "@storybook/react-vite";

import { ThreadsScreen } from "./ThreadsScreen.tsx";

const at = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

const meta = {
  title: "Phone/ThreadsScreen",
  component: ThreadsScreen,
  args: {
    onOpen: () => {},
    threads: [
      { id: "1", title: "Fix the login redirect loop on expired sessions", space: "Sample app", waiting: "approval", working: true, at: at(1) },
      { id: "2", title: "Pick a chart library", space: "Sample app", waiting: "question", working: true, at: at(12) },
      { id: "3", title: "Release notes", space: "Docs", waiting: "you", note: "Read the draft and say whether it can go out", working: false, at: at(90) },
      { id: "4", title: "Speed up the test run", space: "Sample app", working: true, at: at(3) },
      { id: "5", title: "", space: "", working: false, at: at(4000) },
    ],
  },
} satisfies Meta<typeof ThreadsScreen>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Waiting: Story = {};
export const Empty: Story = { args: { threads: [] } };
export const Loading: Story = { args: { threads: null } };
