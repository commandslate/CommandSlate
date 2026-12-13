import type { Meta, StoryObj } from "@storybook/react-vite";
import { userEvent } from "storybook/test";

import { mocked } from "../../../.storybook/mocks/index.ts";
import { deckFrame, threadStore } from "../../../.storybook/samples/deck.tsx";
import {
  API_CHECKOUT,
  gitRead,
  gitRefused,
  gitWritten,
  MISSING_CHECKOUT,
  PLAN_COMMIT_FIRST,
  PLAN_UP_TO_DATE,
  shipPlan,
  STATUS_CLEAN,
  WEB_CHECKOUT,
  WORKTREE_ROWS,
  type SampleGit,
} from "../../../.storybook/samples/git.ts";
import type { ShipPlan, State } from "../store.ts";
import { SourceControl } from "./SourceControl.tsx";

const withRepos = (extra: Partial<State> = {}, git: SampleGit = {}, plan: ShipPlan = PLAN_COMMIT_FIRST) =>
  mocked({
    store: threadStore(extra),
    bridge: {
      ask: { gitRead: gitRead(git), shipPlan: shipPlan(plan), gitWrite: gitWritten, worktrees: ({ workspaceDir }) => ({ type: "worktrees", workspaceDir, worktrees: WORKTREE_ROWS }) },
    },
  });

const meta = {
  title: "Source Control/SourceControl",
  component: SourceControl,
  decorators: [deckFrame(420, 760)],
  parameters: { layout: "centered", ...withRepos() },
} satisfies Meta<typeof SourceControl>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Two repos, the thread's worktree of acme-api picked: its branch, the commit box, staged and unstaged changes, and the graph. */
export const Default: Story = {};

/** One repo whose folder is gone, which cannot be picked. */
export const WithAMissingRepo: Story = {
  parameters: withRepos({ checkouts: [API_CHECKOUT, WEB_CHECKOUT, MISSING_CHECKOUT] }),
};

/** A clean checkout on main, up to date. */
export const Clean: Story = {
  parameters: withRepos({ checkouts: [WEB_CHECKOUT] }, { status: STATUS_CLEAN }, PLAN_UP_TO_DATE),
};

/** The engine has not answered: the repos show, their contents wait. */
export const Reading: Story = {
  // Story mocks merge over the meta's, so the reads are answered with nothing rather than left out.
  parameters: mocked({ store: threadStore(), bridge: { ask: { gitRead: () => undefined, shipPlan: () => undefined } } }),
};

/** Git could not read the checkout. */
export const GitRefused: Story = {
  parameters: mocked({ store: threadStore(), bridge: { ask: { gitRead: gitRefused() } } }),
};

/** A thread with no repos. */
export const NoRepos: Story = { parameters: withRepos({ checkouts: [] }) };

/** A teammate's deck: only the worktrees it edits in, never the workspace's own checkouts. */
export const Teammate: Story = {
  parameters: withRepos({ view: "team", threadId: null, teammateId: "mate-ada", checkouts: [], teammateCheckouts: [API_CHECKOUT, WEB_CHECKOUT] }),
};

/** A repo row's menu, open: copy its path or see the worktrees. */
export const RepoMenuOpen: Story = {
  play: async ({ canvasElement }) => {
    const menu = canvasElement.querySelector<HTMLElement>('[data-action="repo-menu"]');
    if (menu) await userEvent.click(menu);
  },
};

/** Review all: the Diff dialog over the panel. */
export const ReviewAll: Story = {
  parameters: { layout: "fullscreen" },
  play: async ({ canvasElement }) => {
    const review = canvasElement.querySelector<HTMLElement>('[data-action="review-all"]');
    if (review) await userEvent.click(review);
  },
};
