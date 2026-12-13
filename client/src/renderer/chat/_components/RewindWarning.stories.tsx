import type { Meta, StoryObj } from "@storybook/react-vite";

import { RewindWarning } from "./RewindWarning.tsx";

const plan = {
  type: "rewindPlan" as const,
  turnId: "u-1",
  available: true,
  files: 4,
  commitsMade: false,
  commitCount: 0,
  commitsCounted: true,
  handEdited: ["src/auth/session.ts", "README.md"],
  repos: [{ name: "acme-web", files: 4, commitSubjects: [] }],
};

const meta = {
  title: "Chat/RewindWarning",
  component: RewindWarning,
  args: { plan, onConfirm: async () => undefined, onClose: () => undefined },
} satisfies Meta<typeof RewindWarning>;

export default meta;
type Story = StoryObj<typeof meta>;

export const HandEdits: Story = {};

export const CommitsSince: Story = { args: { plan: { ...plan, handEdited: [], commitsMade: true, commitCount: 2 } } };

/** The branch moved off the message's line: a switch or a reset. */
export const BranchMoved: Story = { args: { plan: { ...plan, handEdited: [], commitsMade: true, commitsCounted: false } } };

/** More hand edits than the list shows. */
export const ManyHandEdits: Story = {
  args: { plan: { ...plan, commitsMade: true, commitCount: 1, handEdited: Array.from({ length: 12 }, (_, i) => `acme-web/src/file-${i + 1}.ts`) } },
};
