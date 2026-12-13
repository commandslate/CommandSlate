import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import { expect, fn, userEvent, within } from "storybook/test";

import { l10n } from "../../l10n.ts";
import { Button } from "../../ui/Button.tsx";
import { OutsideApprovalDialog } from "./OutsideApprovalDialog.tsx";

const meta = {
  title: "Shell/OutsideApprovalDialog",
  component: OutsideApprovalDialog,
  parameters: { layout: "fullscreen" },
  args: {
    ask: { requestId: "a1b2c3", clientName: "Claude Desktop", callback: "127.0.0.1:53682" },
    onAnswer: fn(),
  },
  // An answered dialog leaves a button to bring it back, so the story can be run again.
  render: function Render(args) {
    const [open, setOpen] = useState(true);
    if (!open)
      return (
        <div style={{ padding: 16 }}>
          <Button onClick={() => setOpen(true)}>{l10n.outside.approvalAllow}</Button>
        </div>
      );
    return (
      <OutsideApprovalDialog
        {...args}
        onAnswer={(level) => {
          args.onAnswer(level);
          setOpen(false);
        }}
      />
    );
  },
} satisfies Meta<typeof OutsideApprovalDialog>;

export default meta;
type Story = StoryObj<typeof meta>;

/** A first sign-in: Read only is chosen until the operator picks more. */
export const Default: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByRole("radio", { name: new RegExp(l10n.outside.levelReadOnly) })).toBeChecked();
  },
};

/** Allow answers with the level picked. */
export const AllowAskEachTime: Story = {
  play: async ({ canvasElement, args }) => {
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole("radio", { name: new RegExp(l10n.outside.levelAskEachTime) }));
    await userEvent.click(canvas.getByRole("button", { name: l10n.outside.approvalAllow }));
    await expect(args.onAnswer).toHaveBeenCalledWith("ask");
  },
};

/** Don't allow, like Escape and the scrim, is a refusal. */
export const Refuse: Story = {
  play: async ({ canvasElement, args }) => {
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole("radio", { name: new RegExp(l10n.outside.levelFullAccess) }));
    await userEvent.click(canvas.getByRole("button", { name: l10n.outside.approvalDeny }));
    await expect(args.onAnswer).toHaveBeenCalledWith(null);
  },
};

/** Don't allow has the keyboard on open, so Escape at once is a refusal. */
export const EscapeRefuses: Story = {
  play: async ({ canvasElement, args }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByRole("button", { name: l10n.outside.approvalDeny })).toHaveFocus();
    await userEvent.keyboard("{Escape}");
    await expect(args.onAnswer).toHaveBeenCalledWith(null);
  },
};

/** A paired computer's sign-in (prompt1) says which computer it is on. */
export const OnPairedComputer: Story = {
  args: {
    ask: { requestId: "g7h8i9", clientName: "Claude Desktop", callback: "127.0.0.1:53682", environmentId: "env-1", hostName: "Studio Mac" },
  },
  // The dialog renders outside the story's root, so look in the whole page, and wait for it.
  play: async () => {
    await expect(await within(document.body).findByText(l10n.outside.promptOn("Studio Mac"))).toBeVisible();
  },
};

/** A long client name and callback wrap rather than widen the dialog. */
export const LongName: Story = {
  args: {
    ask: {
      requestId: "d4e5f6",
      clientName: "A very long outside agent name that someone registered for their own tooling",
      callback: "localhost:61234",
    },
  },
};
