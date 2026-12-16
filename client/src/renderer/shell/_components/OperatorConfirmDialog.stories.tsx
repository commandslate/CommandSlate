import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, userEvent, within } from "storybook/test";

import { OperatorConfirmDialog } from "./OperatorConfirmDialog.tsx";

const meta = {
  title: "Shell/OperatorConfirmDialog",
  component: OperatorConfirmDialog,
  args: {
    onAnswer: fn(),
    ask: {
      requestId: "c-1",
      kind: "push",
      by: "Rate limit the public API",
      title: "Push 2 branch(es) to origin?",
      detail: ["acme-api: pushes feature/rate-limit (3 new commits)", "acme-web: pushes feature/rate-limit (1 new commit)", "Only this thread's branches; never a base, never forced."],
    },
  },
} satisfies Meta<typeof OperatorConfirmDialog>;
export default meta;
type Story = StoryObj<typeof meta>;

/** Push guard's card for a push the operator asked for. */
export const Push: Story = {};

/** A landed release's outward step: nothing goes out until Release is clicked, whoever asked. */
export const Release: Story = {
  args: {
    ask: {
      requestId: "c-2",
      kind: "release",
      by: "Rate limit the public API",
      title: "Release acme-api v1.4.2: run the publish steps?",
      detail: ["acme-api: git push origin v1.4.2", "This goes out (push, publish). It cannot be taken back from CommandSlate."],
    },
  },
  play: async ({ args }) => {
    const body = within(document.body);
    await expect(body.getByText(/runs the release's outward step/)).toBeVisible();
    await userEvent.click(body.getByRole("button", { name: "Release" }));
    await expect(args.onAnswer).toHaveBeenCalledWith(true);
  },
};

/** Not now, Escape and the scrim are all a no. */
export const ReleaseNotNow: Story = {
  args: Release.args,
  play: async ({ args }) => {
    await userEvent.click(within(document.body).getByRole("button", { name: "Not now" }));
    await expect(args.onAnswer).toHaveBeenCalledWith(false);
  },
};
