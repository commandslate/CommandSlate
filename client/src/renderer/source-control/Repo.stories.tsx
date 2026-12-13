import type { Meta, StoryObj } from "@storybook/react-vite";
import { fn, userEvent, waitFor } from "storybook/test";

import { clickFirst } from "../../../.storybook/fixtures/play.ts";
import { mocked, SAMPLE_STATUS } from "../../../.storybook/mocks/index.ts";
import { deckFrame, threadStore } from "../../../.storybook/samples/deck.tsx";
import {
  API_CHECKOUT,
  commitDetail,
  commitFileDiff,
  MERGE_STOPPED,
  mergeState,
  NOTHING_STOPPED,
  COMMITS,
  gitRead,
  gitRefused,
  gitWritten,
  logOf,
  PLAN_COMMIT_FIRST,
  PLAN_NO_BRANCH,
  PLAN_OPEN_PR,
  PLAN_PULL,
  PLAN_UP_TO_DATE,
  shipPlan,
  STATUS_CLEAN,
  STATUS_CONFLICTED,
  STATUS_UNSTAGED,
  WEB_CHECKOUT,
  type SampleGit,
} from "../../../.storybook/samples/git.ts";
import { l10n } from "../l10n.ts";
import type { ShipPlan } from "../store.ts";
import { Repo } from "./Repo.tsx";

const git = (sample: SampleGit = {}, plan: ShipPlan = PLAN_COMMIT_FIRST) =>
  mocked({ store: threadStore(), bridge: { ask: { gitRead: gitRead(sample), shipPlan: shipPlan(plan), gitWrite: gitWritten } } });

const meta = {
  title: "Source Control/Repo",
  component: Repo,
  decorators: [deckFrame(420, 760)],
  // No dock: the graph is SourceControl's story, docked at the panel's foot.
  args: { checkout: API_CHECKOUT, dock: null, onWorktrees: fn() },
  argTypes: { checkout: { control: "object" } },
  parameters: { layout: "centered", ...git() },
} satisfies Meta<typeof Repo>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Staged and unstaged changes on a feature branch; the ship button waits on a commit. */
export const WithChanges: Story = {};

/** Nothing staged: only the changes, each with stage and discard on hover. */
export const NothingStaged: Story = { parameters: git({ status: STATUS_UNSTAGED }) };

/** Clean and committed: Open pull request leads. */
export const ReadyToShip: Story = { parameters: git({ status: STATUS_CLEAN }, PLAN_OPEN_PR) };

/** Behind its upstream: Pull leads. */
export const Behind: Story = { parameters: git({ status: STATUS_CLEAN }, PLAN_PULL) };

/** On main in the main checkout, nothing to do. */
export const UpToDate: Story = { args: { checkout: WEB_CHECKOUT }, parameters: git({ status: STATUS_CLEAN, log: logOf(COMMITS.slice(4)) }, PLAN_UP_TO_DATE) };

/** Files both sides changed. */
export const Conflicted: Story = { parameters: git({ status: STATUS_CONFLICTED }) };

/** A detached HEAD: pull and push are off, and nothing ships. */
export const Detached: Story = {
  args: { checkout: { ...API_CHECKOUT, branch: null, ahead: 0, behind: 0 } },
  parameters: git({}, PLAN_NO_BRANCH),
};

/** A long history: Load more under the graph. */
export const LongHistory: Story = {
  parameters: git({ status: STATUS_CLEAN, log: logOf(Array.from({ length: 60 }, (_, i) => ({ short: `c${String(i).padStart(6, "0")}`, parents: [`c${String(i + 1).padStart(6, "0")}`], subject: `chore: step ${60 - i}`, author: "Sample Author", when: `${i + 1} days ago` }))) }, PLAN_UP_TO_DATE),
};

/** Git refused the read: the panel says so under the commit box. */
export const Refused: Story = { parameters: mocked({ bridge: { ask: { gitRead: gitRefused() } } }) };

/** A change opened on its diff. */
export const ChangeOpen: Story = { play: clickFirst('[data-change="src/server.ts"][data-staged="false"] button') };

/** The branch menu: fetch, switch, a new branch, the worktrees. */
export const BranchMenuOpen: Story = { play: clickFirst('[data-action="branch-menu"]') };

/** Switch branch, over the panel. */
export const SwitchingBranch: Story = {
  play: async (context) => {
    await clickFirst('[data-action="branch-menu"]')(context);
    // The menu hangs off the window, outside the story's root.
    const item = await waitFor(() => {
      const found = [...document.querySelectorAll<HTMLElement>("button")].find((el) => el.textContent?.trim() === l10n.scSwitchBranch);
      if (!found) throw new Error("No Switch branch item yet");
      return found;
    });
    await userEvent.click(item);
  },
};

/** Discard asks first. */
export const DiscardConfirm: Story = { play: clickFirst('[data-change="src/server.ts"][data-staged="false"] [data-action="discard"]') };

/** A merge stopped on conflicts: the conflict view sits above the changes. */
export const MergeStopped: Story = {
  parameters: mocked({
    store: threadStore({ status: { ...SAMPLE_STATUS, capabilities: ["conflict1", "cdetail1"] } }),
    bridge: { ask: { gitRead: gitRead({ status: STATUS_CONFLICTED }), shipPlan: shipPlan(PLAN_COMMIT_FIRST), gitWrite: gitWritten, mergeState: mergeState(MERGE_STOPPED) } },
  }),
};

/** A commit in the graph opened on its detail. */
export const CommitOpen: Story = {
  parameters: mocked({
    store: threadStore({ status: { ...SAMPLE_STATUS, capabilities: ["conflict1", "cdetail1"] } }),
    bridge: { ask: { gitRead: gitRead({ status: STATUS_CLEAN }), shipPlan: shipPlan(PLAN_OPEN_PR), mergeState: mergeState(NOTHING_STOPPED), commitDetail: commitDetail(), commitFileDiff } },
  }),
  play: clickFirst('[data-commit="9f3c2a1"][data-opens]'),
};

/** The ship menu: every other way to ship, each that cannot run with its reason. */
export const ShipMenuOpen: Story = { parameters: git({ status: STATUS_CLEAN }, PLAN_OPEN_PR), play: clickFirst('[data-action="ship-menu"]') };
