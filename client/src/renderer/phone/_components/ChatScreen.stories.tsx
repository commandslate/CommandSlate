import type { Meta, StoryObj } from "@storybook/react-vite";

import { ChatScreen } from "./ChatScreen.tsx";

const chat = {
  threadId: "1",
  provider: "claude",
  live: true,
  working: true,
  more: true,
  messages: [
    { id: "a", seq: 1, at: 0, kind: "user" as const, text: "Fix the redirect loop" },
    { id: "b", seq: 2, at: 0, kind: "tool" as const, text: "Read a file", tool: "Read", detail: "src/session.ts", resolvedAt: 1 },
    { id: "c", seq: 3, at: 0, kind: "assistant" as const, text: "The cookie outlives the session. I will run the tests with a fix." },
  ],
};
const about = { id: "1", title: "Fix the login redirect loop", space: "Sample app", working: true, at: "" };
const meta = { title: "Phone/ChatScreen", component: ChatScreen, args: { thread: "1", about, chat, gone: false, away: false, ask: async () => {}, onBack: () => {} } } satisfies Meta<typeof ChatScreen>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Working: Story = {};
export const Asking: Story = { args: { chat: { ...chat, approvals: [{ requestId: "1", tool: "Bash", input: { command: "npm test -- session" }, canRemember: false }] } } };
export const Queued: Story = { args: { chat: { ...chat, queued: [{ id: "q", text: "Then open a pull request", files: [] }] } } };
export const Gone: Story = { args: { chat: null, gone: true } };
