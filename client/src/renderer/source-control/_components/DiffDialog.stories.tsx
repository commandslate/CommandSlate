import type { Meta, StoryObj } from "@storybook/react-vite";
import { fn } from "storybook/test";

import { clickFirst, clickInPage } from "../../../../.storybook/fixtures/play.ts";
import { mocked } from "../../../../.storybook/mocks/index.ts";
import { threadStore } from "../../../../.storybook/samples/deck.tsx";
import {
  API_CHECKOUT,
  gitRead,
  gitRefused,
  gitWritten,
  PLAN_COMMIT_FIRST,
  PLAN_OPEN_MR,
  PLAN_OPEN_PR,
  PLAN_VIEW_PR,
  shipPlan,
  STATUS_CLEAN,
  WEB_CHECKOUT,
  type SampleGit,
} from "../../../../.storybook/samples/git.ts";
import type { ShipPlan } from "../../store.ts";
import { DiffDialog } from "./DiffDialog.tsx";

const git = (sample: SampleGit = {}, plan: ShipPlan = PLAN_COMMIT_FIRST) =>
  mocked({ store: threadStore(), bridge: { ask: { gitRead: gitRead(sample), shipPlan: shipPlan(plan), gitWrite: gitWritten } } });

const meta = {
  title: "Source Control/DiffDialog",
  component: DiffDialog,
  args: { checkout: API_CHECKOUT, onClose: fn() },
  argTypes: { checkout: { control: "object" } },
  parameters: { layout: "fullscreen", ...git() },
} satisfies Meta<typeof DiffDialog>;

export default meta;
type Story = StoryObj<typeof meta>;

/** The branch against main: the counts, each file closed, and uncommitted work with its commit box at the foot. */
export const Default: Story = {};

/** Opened over several repos: a tab for each across the top. */
export const SeveralRepos: Story = { args: { checkouts: [API_CHECKOUT, WEB_CHECKOUT] } };

/** The second repo's tab, picked. */
export const SecondRepo: Story = { args: { checkouts: [API_CHECKOUT, WEB_CHECKOUT] }, play: clickFirst('[data-repo-tab="acme-web"]') };

/** Committed and clean: the foot offers the ship steps alone, in its Actions menu. */
export const ReadyToShip: Story = { parameters: git({ status: STATUS_CLEAN }, PLAN_OPEN_PR) };

/** The Actions menu open: the branch's steps, then, apart, the ones that land it. */
export const ActionsOpen: Story = { parameters: git({ status: STATUS_CLEAN }, PLAN_OPEN_PR), play: clickInPage('[data-action="ship-actions"]:not(:disabled)') };

/** On GitLab the steps say merge request. */
export const GitLab: Story = { parameters: git({ status: STATUS_CLEAN }, PLAN_OPEN_MR) };

/** A request is open already, and a commit since (a fix for its checks): Push branch updates it. */
export const RequestOpen: Story = { parameters: git({ status: STATUS_CLEAN }, PLAN_VIEW_PR) };

/** A request is open but this branch has no upstream, never pushed from here: the push stays Push branch only. */
export const RequestOpenNeverPushed: Story = { parameters: git({ status: STATUS_CLEAN }, { ...PLAN_VIEW_PR, upstream: undefined }) };

/** A file opened on its lines. */
export const FileOpen: Story = { play: clickFirst('[data-file="src/server.ts"] button') };

/** Every file opened. */
export const AllOpen: Story = { play: clickFirst('[data-action="view-diff"]') };

/** A comment being written on a line. */
export const Commenting: Story = {
  play: async (context) => {
    await clickFirst('[data-file="src/server.ts"] button')(context);
    // The lines are read once the file opens; the click waits for them.
    await clickFirst('[data-file="src/server.ts"] [data-line="20"] [data-action="comment-line"]')(context);
  },
};

/** The facts folded away, for room. */
export const FactsFolded: Story = { play: clickFirst('[data-action="fold-facts"]') };

/** The target menu, open on every local and remote branch. */
export const PickingTarget: Story = { play: clickFirst('[data-action="pick-target"]') };

/** Nothing changed against the target. */
export const NoChanges: Story = { parameters: git({ status: STATUS_CLEAN, nameStatus: "", numstat: "", commits: 0 }, PLAN_OPEN_PR) };

/** No shared history: only what is uncommitted can be told apart. */
export const NoSharedHistory: Story = { parameters: git({ shared: false }) };

/** Git refused the reads. */
export const Refused: Story = { parameters: mocked({ bridge: { ask: { gitRead: gitRefused() } } }) };
