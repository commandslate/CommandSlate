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

/**
 * ship1: the operator asked the thread's agent to deploy. It read the version
 * on main; nothing goes up until Deploy is clicked, in either shipping mode.
 */
export const Deploy: Story = {
  args: {
    ask: {
      requestId: "c-2",
      kind: "deploy",
      by: "Rate limit the public API",
      title: "Deploy Worker acme-api 1.4.2 to production?",
      detail: ["Cloudflare from main at 3f9c2a1d0", "In /Users/sample/CommandSlate/repos/acme/acme-api", "Runs: npm run build, then wrangler deploy"],
    },
  },
  play: async ({ args }) => {
    const body = within(document.body);
    await expect(body.getByText(/builds and deploys the merged main checkout/)).toBeVisible();
    await userEvent.click(body.getByRole("button", { name: "Deploy" }));
    await expect(args.onAnswer).toHaveBeenCalledWith(true);
  },
};

/** Not now, Escape and the scrim are all a no. */
export const DeployNotNow: Story = {
  args: Deploy.args,
  play: async ({ args }) => {
    await userEvent.click(within(document.body).getByRole("button", { name: "Not now" }));
    await expect(args.onAnswer).toHaveBeenCalledWith(false);
  },
};
