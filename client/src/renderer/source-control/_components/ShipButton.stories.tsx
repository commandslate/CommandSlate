import type { Meta, StoryObj } from "@storybook/react-vite";
import { fn, userEvent } from "storybook/test";

import { deckStrip } from "../../../../.storybook/samples/deck.tsx";
import {
  PLAN_COMMIT,
  PLAN_COMMIT_FIRST,
  PLAN_NO_BRANCH,
  PLAN_OPEN_MR,
  PLAN_OPEN_PR,
  PLAN_PULL,
  PLAN_SIGNED_OUT,
  PLAN_UP_TO_DATE,
  PLAN_VIEW_PR,
} from "../../../../.storybook/samples/git.ts";
import { ShipButton } from "./ShipButton.tsx";

const PLANS = { PLAN_COMMIT, PLAN_COMMIT_FIRST, PLAN_OPEN_PR, PLAN_OPEN_MR, PLAN_VIEW_PR, PLAN_PULL, PLAN_UP_TO_DATE, PLAN_SIGNED_OUT, PLAN_NO_BRANCH };

const meta = {
  title: "Source Control/ShipButton",
  component: ShipButton,
  decorators: [deckStrip(380, { padding: "var(--cs-space-md)" })],
  args: { plan: PLAN_OPEN_PR, busy: false, onAct: fn() },
  argTypes: {
    plan: { control: "select", options: Object.keys(PLANS), mapping: PLANS, description: "What the engine's ship plan offers." },
    busy: { control: "boolean" },
  },
  parameters: { layout: "centered" },
} satisfies Meta<typeof ShipButton>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Committed and clean: Open pull request. */
export const OpenPullRequest: Story = {};

/** GitLab's word is merge request. */
export const OpenMergeRequest: Story = { args: { plan: PLAN_OPEN_MR } };

/** Staged work and a message: Commit. */
export const Commit: Story = { args: { plan: PLAN_COMMIT } };

/** A dirty tree and no message: the step is off, and says why on hover. */
export const CommitFirst: Story = { args: { plan: PLAN_COMMIT_FIRST } };

/** Behind the upstream: Pull. */
export const Pull: Story = { args: { plan: PLAN_PULL } };

/** A request is open: push the newer commits. */
export const RequestOpen: Story = { args: { plan: PLAN_VIEW_PR } };

/** Nothing to ship. */
export const UpToDate: Story = { args: { plan: PLAN_UP_TO_DATE } };

/** A detached HEAD. */
export const NoBranch: Story = { args: { plan: PLAN_NO_BRANCH } };

/** A step running. */
export const Busy: Story = { args: { busy: true } };

/** The menu: every other way to ship, each step that cannot run with its reason, then Check again. */
export const MenuOpen: Story = {
  args: { plan: PLAN_PULL },
  play: async ({ canvasElement }) => {
    const menu = canvasElement.querySelector<HTMLElement>('[data-action="ship-menu"]');
    if (menu) await userEvent.click(menu);
  },
};
