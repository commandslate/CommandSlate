import type { Meta, StoryObj } from "@storybook/react-vite";
import { fn, userEvent } from "storybook/test";

import { deckStrip } from "../../../../.storybook/samples/deck.tsx";
import { API_CHECKOUT, WEB_CHECKOUT } from "../../../../.storybook/samples/git.ts";
import { BranchBar } from "./BranchBar.tsx";

const meta = {
  title: "Source Control/BranchBar",
  component: BranchBar,
  decorators: [deckStrip(420)],
  args: {
    checkout: WEB_CHECKOUT,
    busy: false,
    onPull: fn(),
    onPush: fn(),
    onFetch: fn(),
    onRefresh: fn(),
    onSwitch: fn(),
    onNewBranch: fn(),
    onWorktrees: fn(),
  },
  argTypes: {
    checkout: { control: "object", description: "Its branch, whether it is the thread's own worktree, and how far ahead and behind." },
    busy: { control: "boolean", description: "A write is running: the buttons are off and refresh spins." },
  },
  parameters: { layout: "centered" },
} satisfies Meta<typeof BranchBar>;

export default meta;
type Story = StoryObj<typeof meta>;

/** The main checkout on main, level with origin. */
export const Default: Story = {};

/** The thread's own worktree (the lock), ahead of and behind its upstream: the counts ride on pull and push. */
export const WorktreeAheadAndBehind: Story = { args: { checkout: API_CHECKOUT } };

/** A write running. */
export const Busy: Story = { args: { checkout: API_CHECKOUT, busy: true } };

/** A detached HEAD: there is nothing to pull or push. */
export const Detached: Story = { args: { checkout: { ...WEB_CHECKOUT, branch: null } } };

/** A long branch name gives way before the buttons. */
export const LongBranch: Story = {
  args: { checkout: { ...API_CHECKOUT, branch: "feature/ENG-142-rate-limit-the-public-api-per-key-with-token-buckets", ahead: 12, behind: 140 } },
};

/** The menu at the far right: fetch, switch, a new branch and the worktrees. */
export const MenuOpen: Story = {
  play: async ({ canvasElement }) => {
    const menu = canvasElement.querySelector<HTMLElement>('[data-action="branch-menu"]');
    if (menu) await userEvent.click(menu);
  },
};
