import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import { expect, fn, userEvent, within } from "storybook/test";

import type { ThreadRef } from "../../../engine/wire.ts";
import { l10n } from "../../l10n.ts";
import { ThreadChips } from "./ThreadChips.tsx";

const REFS: ThreadRef[] = [
  { threadId: "t-1", title: "Rate limit the public API" },
  { threadId: "t-3", title: "Share types between web and api" },
];

const meta = {
  title: "Chat/ThreadChips",
  component: ThreadChips,
  args: { refs: REFS },
  argTypes: {
    refs: { control: "object" },
    align: { control: "inline-radio", options: [undefined, "right"] },
  },
  decorators: [
    (Story) => (
      <div style={{ maxWidth: 720 }}>
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof ThreadChips>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Over the composer: each chip can be taken off before the message is sent. */
export const InTheComposer: Story = {
  args: { onRemove: fn() },
  // The chips hold their own list, so taking one off shows; the callback still logs.
  render: function Render(args) {
    const [refs, setRefs] = useState(args.refs);
    return <ThreadChips {...args} refs={refs} onRemove={(index) => (setRefs(refs.filter((_, i) => i !== index)), args.onRemove?.(index))} />;
  },
  play: async ({ canvasElement, args }) => {
    await userEvent.click(within(canvasElement).getByLabelText(l10n.threadRefs.removeNamed("Rate limit the public API")));
    await expect(args.onRemove).toHaveBeenCalledWith(0);
    await expect(canvasElement.querySelectorAll("[data-thread-ref]")).toHaveLength(1);
  },
};

/** Under a sent message, at the right: a chip opens its thread. */
export const UnderAMessage: Story = {
  args: { align: "right", onOpen: fn() },
  play: async ({ canvasElement, args }) => {
    await userEvent.click(within(canvasElement).getByText("Share types between web and api"));
    await expect(args.onOpen).toHaveBeenCalledWith("t-3");
  },
};

/** A thread the space no longer has: its chip stays, quiet, and opens nothing. */
export const ThreadGone: Story = {
  args: { align: "right", onOpen: fn(), canOpen: (threadId) => threadId !== "t-3" },
  play: async ({ canvasElement, args }) => {
    await userEvent.click(within(canvasElement).getByText("Share types between web and api"));
    await expect(args.onOpen).not.toHaveBeenCalled();
    await expect(canvasElement.querySelector('[data-thread-ref="t-3"] [data-gone]')).toHaveAttribute("title", l10n.threadRefs.gone);
  },
};

/** A long title is cut short; the chip keeps its width. */
export const LongTitle: Story = {
  args: { onRemove: fn(), refs: [{ threadId: "t-9", title: "Refresh the session token before it expires and send people back to the login page with a note" }] },
};

/** Nothing referred to: nothing drawn. */
export const Empty: Story = { args: { refs: [] } };
