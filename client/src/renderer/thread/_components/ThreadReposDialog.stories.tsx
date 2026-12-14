import type { Meta, StoryObj } from "@storybook/react-vite";
import { fn } from "storybook/test";

import { clickFirst, clickInPage } from "../../../../.storybook/fixtures/play.ts";
import { API, DOCS, THREADS, WEB } from "../../../../.storybook/mocks/sampleBoard.ts";
import type { ThreadRecord } from "../../../engine/wire.ts";
import type { RemoteRepoState } from "../../lib/remoteRoute.ts";
import { ThreadReposDialog } from "./ThreadReposDialog.tsx";

const rate = THREADS[0]!;
const withWorktree: ThreadRecord = {
  ...rate,
  folders: [API.toLowerCase()],
  worktrees: [{ folder: API.toLowerCase(), path: `${API}-t-rate`, branch: "feature/rate-limiting", provenance: "created" }],
};

const meta = {
  title: "Thread/ThreadReposDialog",
  component: ThreadReposDialog,
  args: { thread: withWorktree, folders: [API, WEB, DOCS], onClose: fn(), onSave: fn(async () => {}) },
  parameters: { layout: "fullscreen" },
} satisfies Meta<typeof ThreadReposDialog>;

export default meta;
type Story = StoryObj<typeof meta>;

/** The thread's repos ticked; the one it has a worktree in says so. */
export const Default: Story = {};

/** A thread made with no repos: nothing ticked, every linked repo offered. */
export const NoReposYet: Story = { args: { thread: { ...rate, folders: [], worktrees: [] } } };

/** Unticking a repo the thread has a worktree in asks before Save takes it off. */
export const DropWorktreeRepo: Story = {
  play: async (context) => {
    await clickInPage('[data-repo="acme-api"] [data-action="thread-repo-toggle"]')(context);
    await clickInPage('[data-action="thread-repos-save"]')(context);
  },
};

/** The workspace has no linked repos. */
export const NoLinkedRepos: Story = { args: { folders: [] } };

/**
 * A folder chosen from elsewhere on this computer (anyf1) is listed after the workspace's, so unticking it takes
 * it off; drawn as its worktree spells it, not as the record's lowercase.
 */
export const FolderFromElsewhere: Story = {
  args: {
    thread: {
      ...rate,
      folders: [API.toLowerCase(), "/users/sample/tools/myscripts"],
      worktrees: [{ folder: "/Users/sample/Tools/MyScripts", path: "/Users/sample/.cs/wt/my-1234567", branch: "feature/rate-limiting", provenance: "created" }],
    },
  },
};

/** A refusal stays on screen under the list. */
export const Refused: Story = {
  args: { thread: { ...rate, folders: [], worktrees: [] }, onSave: fn(async () => Promise.reject(new Error("acme-web: the worktree directory already exists - nothing was created"))) },
  play: async (context) => {
    await clickFirst('[data-repo="acme-web"] [data-action="thread-repo-toggle"]')(context);
    await clickInPage('[data-action="thread-repos-save"]')(context);
  },
};

/** A remote thread: each repo says what it comes to on that computer, and one it cannot get is not offered. */
export const OnAnotherComputer: Story = {
  args: {
    remote: {
      host: "MacBook Air",
      states: new Map<string, RemoteRepoState>([
        [API.toLowerCase(), { folder: API, name: "acme-api", state: "ready", hostPath: "/home/sample/CommandSlate/repos/Acme/acme-api" }],
        [WEB.toLowerCase(), { folder: WEB, name: "acme-web", state: "clone" }],
        [DOCS.toLowerCase(), { folder: DOCS, name: "acme-docs", state: "blocked", why: "no_remote", pushable: false }],
      ]),
    },
  },
};

/** The computer's own checkouts this space has no repo of, offered under a heading of their own. */
export const WithHostOnlyRepos: Story = {
  args: {
    remote: {
      host: "MacBook Air",
      states: new Map<string, RemoteRepoState>([
        [API.toLowerCase(), { folder: API, name: "acme-api", state: "ready", hostPath: "/home/sample/CommandSlate/repos/Acme/acme-api" }],
        [WEB.toLowerCase(), { folder: WEB, name: "acme-web", state: "clone" }],
        [DOCS.toLowerCase(), { folder: DOCS, name: "acme-docs", state: "ready", hostPath: "/home/sample/CommandSlate/repos/Acme/acme-docs" }],
      ]),
      hostOnly: ["/home/sample/code/infra-scripts", "/home/sample/code/home-lab"],
    },
  },
};
