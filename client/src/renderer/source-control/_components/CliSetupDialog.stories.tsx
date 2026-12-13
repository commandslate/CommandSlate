import type { Meta, StoryObj } from "@storybook/react-vite";
import { fn } from "storybook/test";

import { CliSetupDialog } from "./CliSetupDialog.tsx";

const meta = {
  title: "Source Control/CliSetupDialog",
  component: CliSetupDialog,
  args: {
    setup: { problem: "signedOut", cli: "gh", detail: "You are not logged into any GitHub hosts. To log in, run: gh auth login", loginCommand: "gh auth login --hostname github.com" },
    onCheckAgain: fn(),
    onClose: fn(),
  },
  argTypes: { setup: { control: "object", description: "What is wrong with the host's CLI, and the command the operator runs." } },
  parameters: { layout: "fullscreen" },
} satisfies Meta<typeof CliSetupDialog>;

export default meta;
type Story = StoryObj<typeof meta>;

/** GitHub's CLI is installed and signed out. */
export const SignedOut: Story = {};

/** GitLab's CLI is not installed. */
export const Missing: Story = {
  args: { setup: { problem: "missing", cli: "glab", detail: "", loginCommand: "glab auth login --hostname gitlab.com" } },
};

/** A self-hosted GitLab: the command names its host. */
export const SelfHosted: Story = {
  args: { setup: { problem: "signedOut", cli: "glab", detail: "glab: no token found for git.acme.test", loginCommand: "glab auth login --hostname git.acme.test" } },
};
