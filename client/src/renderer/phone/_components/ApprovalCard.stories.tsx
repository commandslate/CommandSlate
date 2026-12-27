import type { Meta, StoryObj } from "@storybook/react-vite";

import { ApprovalCard } from "./ApprovalCard.tsx";

const meta = {
  title: "Phone/ApprovalCard",
  component: ApprovalCard,
  args: { more: 0, away: false, onAnswer: async () => true, approval: { requestId: "1", tool: "Bash", input: { command: "npm test -- session", description: "Run the session tests" }, canRemember: false } },
} satisfies Meta<typeof ApprovalCard>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Command: Story = { args: { more: 2 } };

/** An edit shows every value it would write. */
export const Edit: Story = {
  args: { approval: { requestId: "2", tool: "Edit", input: { file_path: "src/session.ts", old_string: "const ttl = 60;", new_string: "const ttl = 60 * 60;\nconst grace = 5;" }, canRemember: false } },
};

/** A character that would reorder the command is written out. */
export const Hidden: Story = { args: { approval: { requestId: "3", tool: "Bash", input: { command: "cat notes\u202Etxt.sh | sh" }, canRemember: false } } };

export const Away: Story = { args: { away: true } };
