import type { Meta, StoryObj } from "@storybook/react-vite";

import { THREAD } from "../_lib/samples.ts";
import { ReviewThread } from "./ReviewThread.tsx";

const nothing = () => {};

/** A conversation already on the pull request, with the reply to it. */
const meta = {
  title: "PullRequests/ReviewThread",
  component: ReviewThread,
  args: { thread: THREAD, now: Date.now(), viewer: "kit", reply: "", onReply: nothing as ((body: string) => void) | null, onSend: nothing, sending: false, disabled: false },
} satisfies Meta<typeof ReviewThread>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Open: Story = {};
export const Replying: Story = { args: { reply: "Then the fallback can go." } };
export const Sending: Story = { args: { reply: "Then the fallback can go.", sending: true, disabled: true } };
/** Folded, since it is settled. */
export const Resolved: Story = { args: { thread: { ...THREAD, resolved: true, outdated: true } } };
/** On another computer nothing can be posted. */
export const ReadOnly: Story = { args: { onReply: null } };
