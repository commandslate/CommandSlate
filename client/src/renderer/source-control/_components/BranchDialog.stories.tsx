import type { Meta, StoryObj } from "@storybook/react-vite";
import { fn, userEvent } from "storybook/test";

import { clickFirst } from "../../../../.storybook/fixtures/play.ts";
import { mocked } from "../../../../.storybook/mocks/index.ts";
import { threadStore } from "../../../../.storybook/samples/deck.tsx";
import { API_CHECKOUT, gitRead, gitWritten, gitWriteRefused } from "../../../../.storybook/samples/git.ts";
import { NewBranchDialog, SwitchBranchDialog } from "./BranchDialog.tsx";

const git = (branches?: string[], write = gitWritten) => mocked({ store: threadStore(), bridge: { ask: { gitRead: gitRead({ branches }), gitWrite: write } } });

const meta = {
  title: "Source Control/BranchDialog",
  component: SwitchBranchDialog,
  args: { dir: API_CHECKOUT.path, current: "feature/rate-limits", onDone: fn(), onClose: fn() },
  argTypes: {
    dir: { control: "text" },
    current: { control: "text", description: "The branch the checkout is on; left out of the list, and the new branch's start." },
  },
  parameters: { layout: "fullscreen", ...git() },
} satisfies Meta<typeof SwitchBranchDialog>;

export default meta;
type Story = StoryObj<typeof meta>;

/** The other local branches, newest first, with a filter. */
export const SwitchBranch: Story = {};

/** The filter narrowed to a few. */
export const SwitchFiltered: Story = {
  play: async ({ canvasElement }) => {
    const filter = canvasElement.querySelector<HTMLInputElement>('[data-field="branch-filter"]');
    if (filter) await userEvent.type(filter, "fix");
  },
};

/** No other branch. */
export const SwitchNoBranches: Story = { parameters: git(["feature/rate-limits"]) };

/** Git would not switch: the dialog stays and says why. */
export const SwitchRefused: Story = {
  parameters: git(undefined, gitWriteRefused("error: Your local changes to the following files would be overwritten by checkout:\n\tsrc/server.ts")),
  // The branches are listed once git answers; the click waits for them.
  play: clickFirst('[data-branch="main"]'),
};

/** A new branch from where the checkout is. */
export const NewBranch: Story = {
  render: (args) => <NewBranchDialog {...args} />,
};

/** On no branch: the dialog does not say where it starts. */
export const NewBranchDetached: Story = {
  args: { current: null },
  render: (args) => <NewBranchDialog {...args} />,
};

/** A name git will not take. */
export const NewBranchRefused: Story = {
  parameters: git(undefined, gitWriteRefused("fatal: a branch named 'main' already exists")),
  render: (args) => <NewBranchDialog {...args} />,
  play: async ({ canvasElement }) => {
    const name = canvasElement.querySelector<HTMLInputElement>('[data-field="branch-name"]');
    if (!name) return;
    await userEvent.type(name, "main");
    const create = canvasElement.querySelector<HTMLElement>('[data-action="create-branch"]');
    if (create) await userEvent.click(create);
  },
};
