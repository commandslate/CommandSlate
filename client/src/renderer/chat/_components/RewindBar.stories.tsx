import type { Meta, StoryObj } from "@storybook/react-vite";

import { RewindBar } from "./RewindBar.tsx";

const meta = {
  title: "Chat/RewindBar",
  component: RewindBar,
  decorators: [(Story) => <div style={{ maxWidth: 760 }}>{Story()}</div>],
  args: {
    notice: { mode: "both", files: 3, commitsKept: false, commitCount: 0, failedRepos: [], canUndo: true },
    onUndo: async () => undefined,
    onDismiss: () => undefined,
  },
} satisfies Meta<typeof RewindBar>;

export default meta;
type Story = StoryObj<typeof meta>;

export const CodeAndConversation: Story = {};

export const ConversationOnly: Story = { args: { notice: { mode: "conversation", files: 0, commitsKept: false, commitCount: 0, failedRepos: [], canUndo: true } } };

export const CodeOnlyNothingToRestore: Story = { args: { notice: { mode: "code", files: 0, commitsKept: false, commitCount: 0, failedRepos: [], canUndo: true } } };

/** Commits made since stay on the branch, and one repo could not be restored. */
export const CommitsKeptAndAFailure: Story = {
  args: { notice: { mode: "both", files: 5, commitsKept: true, commitCount: 2, failedRepos: ["acme-api"], canUndo: true } },
};
