import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import { expect, fn, userEvent, waitFor, within } from "storybook/test";

import { l10n } from "../l10n.ts";
import { Button } from "./Button.tsx";
import { Confirm } from "./Confirm.tsx";

const meta = {
  title: "UI/Confirm",
  component: Confirm,
  parameters: { layout: "fullscreen" },
  args: {
    title: l10n.tray.stopTitle(3),
    body: l10n.tray.stopDetail,
    action: l10n.tray.stopConfirm,
    onConfirm: fn(() => Promise.resolve()),
    onClose: fn(),
  },
  argTypes: {
    title: { control: "text" },
    body: { control: "text" },
    action: { control: "text" },
    cancel: { control: "text" },
    danger: { control: "boolean" },
  },
  // A closed dialog leaves a button to bring it back, so the story can be run again.
  render: function Render(args) {
    const [open, setOpen] = useState(true);
    if (!open)
      return (
        <div style={{ padding: 16 }}>
          <Button onClick={() => setOpen(true)}>{args.action}</Button>
        </div>
      );
    return (
      <Confirm
        {...args}
        onClose={() => {
          args.onClose();
          setOpen(false);
        }}
      />
    );
  },
} satisfies Meta<typeof Confirm>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Something that leaves this machine: the action is primary. */
export const Default: Story = {};

/** Something that cannot be taken back: the action is red. */
export const Danger: Story = {
  args: { title: l10n.accessFullConfirmTitle, body: l10n.accessFullAbout, action: l10n.accessFull, danger: true },
};

/** Asked from the keyboard: the action has the keys as it opens, so Enter says yes. */
export const AutoFocus: Story = {
  args: { title: l10n.composerAddRepoTitle("acme-api"), body: l10n.composerAddRepoBody("acme-api"), action: l10n.composerAddRepo, autoFocus: true },
  play: async ({ args }) => {
    await expect(within(document.body).getByRole("button", { name: args.action })).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    await waitFor(() => expect(args.onConfirm).toHaveBeenCalled());
  },
};

/** The way out says what it keeps, rather than Cancel. */
export const CustomCancel: Story = {
  args: {
    title: l10n.prefs.unattendedConfirmTitle,
    body: l10n.prefs.unattendedAllowDescription,
    action: l10n.prefs.unattendedApprove,
    cancel: l10n.prefs.unattendedKeepPausing,
    danger: true,
  },
};

/** A long branch name in the title wraps. */
export const LongTitle: Story = {
  args: {
    title: l10n.scConfirmPushToMain("feature/sample-branch-with-a-rather-long-descriptive-name", "main"),
    body: l10n.scConfirmPushToMainBody("main"),
    action: l10n.ship.pushToMain("main"),
  },
};

/** While the work runs, the action is disabled. */
export const Busy: Story = {
  args: { title: l10n.turnReviewTitle, body: l10n.turnReviewBody, action: l10n.turnReviewAction, onConfirm: fn(() => new Promise<void>(() => {})) },
  play: async ({ canvasElement, args }) => {
    const action = within(canvasElement).getByRole("button", { name: args.action });
    await userEvent.click(action);
    await expect(action).toBeDisabled();
  },
};

/** A refusal stays on screen in the engine's own words, and the action can be tried again. */
export const Refused: Story = {
  args: {
    title: l10n.scConfirmMerge("feature/sample", "main"),
    body: l10n.scConfirmMergeBody("main"),
    action: l10n.ship.mergeLocal("main"),
    onConfirm: fn(() => Promise.reject(new Error("main has moved on since this branch was read; refresh and try again."))),
  },
  play: async ({ canvasElement, args }) => {
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole("button", { name: args.action }));
    await waitFor(() => expect(canvas.getByText(/main has moved on/)).toBeInTheDocument());
    await expect(canvas.getByRole("button", { name: args.action })).toBeEnabled();
  },
};
