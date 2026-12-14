import type { Meta, StoryObj } from "@storybook/react-vite";
import { userEvent } from "storybook/test";

import type { Checkout } from "../../../engine/wire.ts";
import { mocked } from "../../../../.storybook/mocks/index.ts";
import { API, BOARD, CHAT, DOCS, WEB } from "../../../../.storybook/mocks/sampleBoard.ts";
import { RepoStrip } from "./RepoStrip.tsx";
import { useChooseFolders } from "./useChooseFolders.tsx";

const worktree = (folder: string, change: Partial<Checkout> = {}): Checkout => ({
  folder,
  path: `${folder}/.worktrees/t-rate`,
  worktree: true,
  branch: "cs/rate-limiting",
  upstream: true,
  ahead: 3,
  behind: 0,
  changed: 2,
  added: 184,
  deleted: 22,
  base: "main",
  behindBase: 0,
  conflictFiles: [],
  ...change,
});

const click = (selector: string) => {
  const target = document.querySelector<HTMLButtonElement>(selector);
  return target ? userEvent.click(target) : Promise.resolve();
};
const open = () => click('[data-action="repo-strip"]');

const meta = {
  title: "Thread/RepoStrip",
  component: RepoStrip,
  parameters: mocked({ store: BOARD }),
  args: { threadId: "t-rate", checkouts: [worktree(API)] },
  argTypes: { threadId: { control: "text" }, checkouts: { control: "object" } },
  // Under the composer, where the repos open upward.
  decorators: [
    (Story) => (
      <div style={{ height: 380, display: "flex", alignItems: "flex-end", gap: 8, fontSize: "var(--cs-text-small)", color: "var(--cs-text-secondary)" }}>
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof RepoStrip>;

export default meta;
type Story = StoryObj<typeof meta>;

/** One repo: the count and the lines changed. */
export const OneRepo: Story = {};

/** Opened: the repo's branch over its base, its counts, and its diff. */
export const OneRepoOpen: Story = { play: open };

/** The base has moved on: the chip says how far behind, and the repo offers to merge it in. */
export const BehindBase: Story = { args: { checkouts: [worktree(API, { behindBase: 4 })] } };

export const BehindBaseOpen: Story = { ...BehindBase, play: open };

/** Mid-reply: a merge would wait until the reply ends, and the hint says so. */
export const BehindWhileWorking: Story = {
  ...BehindBase,
  parameters: mocked({ store: { chat: { ...CHAT, working: true } } }),
  play: open,
};

/**
 * A merge asked for mid-reply: it is queued, and the merge rows are off until
 * it runs. The queue outlives the story, so this one has a thread of its own.
 */
export const Queued: Story = {
  args: { threadId: "t-queued", checkouts: [worktree(API, { behindBase: 4 })] },
  parameters: mocked({ store: { threadId: "t-queued", chat: { ...CHAT, threadId: "t-queued", working: true } } }),
  play: async () => {
    await open();
    await click('[data-action="repo-merge-base"]');
    await open();
  },
};

/** Several repos, two behind the same base: one row merges it into every repo. */
export const SeveralRepos: Story = {
  args: {
    checkouts: [worktree(API, { behindBase: 2 }), worktree(WEB, { behindBase: 7, added: 40, deleted: 3, changed: 5, ahead: 1 }), worktree(DOCS, { added: 0, deleted: 0, changed: 0, ahead: 0 })],
  },
  play: open,
};

/** Repos behind different bases: the last row merges every base. */
export const DifferentBases: Story = {
  args: { checkouts: [worktree(API, { behindBase: 2 }), worktree(WEB, { base: "develop", behindBase: 5 })] },
  play: open,
};

/** A repo that could not be read: a disabled row with the reason. */
export const Unreadable: Story = {
  args: { checkouts: [worktree(API), { folder: DOCS, path: DOCS, worktree: false, error: "not a git repository" }] },
  play: open,
};

/** A main checkout on a detached HEAD, with no base recorded. */
export const DetachedMainCheckout: Story = {
  args: { checkouts: [{ folder: API, path: API, worktree: false, branch: null, changed: 1, ahead: 0, behind: 0 }] },
  play: open,
};

/** View diff opens the repo's diff dialog; its reads wait on the engine. */
export const ViewDiff: Story = {
  play: async () => {
    await open();
    await click('[data-action="repo-view-diff"]');
  },
};

/** No repos on the thread: the chip still shows, as "0 repos". */
export const NoRepos: Story = { args: { checkouts: [] } };

/** Opened with no repos, on an engine with no folder dialog: only the way to add them. */
export const NoReposOpen: Story = { args: { checkouts: [], onEditRepos: () => {} }, play: open };

/** No repos, where any folder on this computer can go on (anyf1): the chip is Add folder, and opens the folder dialog itself. */
export const AddFolder: Story = { args: { checkouts: [], noRepos: true, onEditRepos: () => {}, onChooseFolder: () => {} } };

/** The chevron beside Add folder: the space's own repos, for a space that has some. */
export const AddFolderOpen: Story = { ...AddFolder, play: open };

/** A space with no repos of its own: Add folder alone. */
export const AddFolderOnly: Story = { args: { checkouts: [], noRepos: true, onChooseFolder: () => {} } };

/** A thread with repos whose checkouts are still loading keeps the count, not Add folder. */
export const ReposLoading: Story = { args: { checkouts: [], noRepos: false, onEditRepos: () => {}, onChooseFolder: () => {} } };

/** With repos, the menu offers Choose a folder beside the repos dialog. */
export const ChooseFolderInMenu: Story = { args: { onEditRepos: () => {}, onChooseFolder: () => {} }, play: open };

/** The chip beside the question a chosen folder that is not a git repo asks. */
function ChipThatAsks(props: Parameters<typeof RepoStrip>[0]) {
  // Stands in for the store's flow: the folder dialog picked a plain folder, which asks.
  const { choose, dialog } = useChooseFolders(async (initialise) => void (await initialise("/Users/sample/notes")));
  return (
    <>
      <RepoStrip {...props} onChooseFolder={choose} />
      {dialog}
    </>
  );
}

/** A chosen folder that is not a git repo: initialise one there, or leave it off. */
export const NotAGitRepo: Story = {
  args: { checkouts: [] },
  render: (args) => <ChipThatAsks {...args} />,
  play: () => click('[data-action="repo-add-folder"]'),
};
