import type { Meta, StoryObj } from "@storybook/react-vite";

import { CallBarView } from "./CallBar.tsx";
import type { CallState } from "./call.ts";

const call = (more: Partial<CallState>): CallState => ({ phase: "live", threadId: "t1", agent: "listening", muted: false, problem: null, detail: null, ...more });

const meta = {
  title: "Voice/CallBar",
  component: CallBarView,
  args: { call: call({}), title: "Add a dark mode toggle to settings", onThread: () => {}, onMute: () => {}, onEnd: () => {} },
} satisfies Meta<typeof CallBarView>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Listening: Story = {};
export const Speaking: Story = { args: { call: call({ agent: "speaking" }) } };
export const Thinking: Story = { args: { call: call({ agent: "thinking" }) } };
export const Muted: Story = { args: { call: call({ muted: true }) } };
export const Connecting: Story = { args: { call: call({ phase: "connecting", agent: "joining" }) } };
export const LongTitle: Story = { args: { call: call({ agent: "speaking" }), title: "Find what slows the engine down when forty threads are open at once on a small laptop" } };
export const Untitled: Story = { args: { title: "" } };
