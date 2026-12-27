import type { Meta, StoryObj } from "@storybook/react-vite";
import { fn } from "storybook/test";

import { mocked, SAMPLE_STATUS } from "../../../../.storybook/mocks/index.ts";
import { SIDEBAR_STATUS, sidebarStore, THREAD_ARCHIVED, THREAD_IDLE, THREAD_MULTI, THREAD_PINNED, THREAD_WORKING } from "../../../../.storybook/samples/sidebar.tsx";
import { ThreadMenu } from "./ThreadMenu.tsx";

const APPS = [
  { id: "code", label: "VS Code", kind: "editor" as const },
  { id: "terminal", label: "Terminal", kind: "terminal" as const },
  { id: "finder", label: "Finder", kind: "files" as const },
];

/**
 * A thread row's right-click menu, open where the pointer was. Its rows run
 * the store's actions, which ask the bridge; the callbacks the row handles
 * itself show under Actions.
 */
const meta = {
  title: "Sidebar/ThreadMenu",
  component: ThreadMenu,
  parameters: { layout: "fullscreen", ...mocked({ store: sidebarStore({ openInApps: APPS }) }) },
  args: { thread: THREAD_WORKING, live: true, at: { x: 40, y: 40 }, onRename: fn(), onDelete: fn(), onMergeBranch: fn(), onClose: fn() },
  argTypes: { live: { control: "boolean" } },
  render: (args) => (
    <div style={{ height: 640 }}>
      <ThreadMenu {...args} />
    </div>
  ),
} satisfies Meta<typeof ThreadMenu>;

export default meta;
type Story = StoryObj<typeof meta>;

/** A working thread with a worktree and a known base: every row. */
export const Working: Story = {};

/** Not on a turn: no Suspend. */
export const NotLive: Story = { args: { live: false } };

/** Two repos, each with its own worktree to open. */
export const TwoRepos: Story = { args: { thread: THREAD_MULTI, live: false } };

export const Pinned: Story = { args: { thread: THREAD_PINNED, live: false } };

export const Archived: Story = { args: { thread: THREAD_ARCHIVED, live: false } };

/** In a window of its own, so it offers Put back. */
export const PoppedOut: Story = { parameters: mocked({ store: { popped: [THREAD_WORKING.id] } }) };

/** No worktree and no base: no merge rows, the repo itself to open. */
export const NoWorktree: Story = { args: { thread: THREAD_IDLE, live: false } };

/** A fork, on an engine that keeps forks: Merge Back into Its Thread, apart from merging a branch. */
export const Fork: Story = {
  args: { thread: { ...THREAD_WORKING, id: "t-rate-limit-fork", forkedFrom: { threadId: THREAD_IDLE.id, title: THREAD_IDLE.title ?? "" } }, live: false, onMergeBack: fn() },
  parameters: mocked({ store: sidebarStore({ openInApps: APPS, status: { ...SIDEBAR_STATUS, capabilities: [...SIDEBAR_STATUS.capabilities, "side1"] } }) }),
};

/** Paired computers (env1) as the move items see them: one ready, one away, one on a CommandSlate too old to take a thread. */
const COMPUTERS = [
  { id: "env-linux", name: "Linux box", deviceId: "dev-1", pinnedCert: "ab".repeat(32), routes: [{ kind: "lan", host: "192.168.1.20", port: 47221 }], state: "ready" as const, capabilities: ["tmove1"] },
  { id: "env-studio", name: "Studio Mac", deviceId: "dev-2", pinnedCert: "cd".repeat(32), routes: [{ kind: "lan", host: "192.168.1.21", port: 47221 }], state: "offline" as const, capabilities: ["tmove1"] },
  { id: "env-mini", name: "Old Mini", deviceId: "dev-3", pinnedCert: "ef".repeat(32), routes: [{ kind: "lan", host: "192.168.1.22", port: 47221 }], state: "ready" as const, capabilities: [] },
];
const MOVES_STATUS = { ...SIDEBAR_STATUS, capabilities: [...SIDEBAR_STATUS.capabilities, "tmove1"] };
const moves = (extra: Parameters<typeof sidebarStore>[0] = {}) => mocked({ store: sidebarStore({ openInApps: APPS, status: MOVES_STATUS, environments: COMPUTERS, ...extra }) });

/**
 * Move to another computer (tmove1): one item per paired computer, the
 * offline one and the one too old to take it disabled with why.
 */
export const MoveToComputers: Story = { args: { live: false }, parameters: moves() };

/** On the Linux box: this computer comes first among where it can go. */
export const MoveFromAnotherComputer: Story = {
  args: { live: false },
  parameters: moves({ remoteThreadHosts: { [THREAD_WORKING.id]: { environmentId: "env-linux", workspaceDir: "/home/sample/.local/share/commandslate/workspaces/acme-1", hostName: "Linux box" } } }),
};

/** A sub-thread moves with its coordinator: every computer disabled, naming the coordinator to move instead. */
export const MoveSubThread: Story = { args: { thread: { ...THREAD_IDLE, parentId: THREAD_WORKING.id }, live: false }, parameters: moves() };

/** Moving now: the items stay, disabled, until it is done. */
export const MoveUnderWay: Story = { args: { live: false }, parameters: moves({ threadMoves: { [THREAD_WORKING.id]: { to: "env-linux" } } }) };

/** Waiting for the turn to end before it moves: the one item gives up waiting. */
export const MoveWaitingForTurn: Story = { parameters: moves({ threadMoves: { [THREAD_WORKING.id]: { to: "env-linux", waiting: true } } }) };

/** A move this window is not running was left unfinished: Cancel the Move undoes it. */
export const MoveLeftUnfinished: Story = {
  args: { thread: { ...THREAD_WORKING, moving: { moveId: "mv-1", to: "Linux box", at: new Date().toISOString() } }, live: false },
  parameters: moves(),
};

const SHELF = { store: sidebarStore({ openInApps: APPS, status: { ...SIDEBAR_STATUS, capabilities: [...SIDEBAR_STATUS.capabilities, "shelf1"] } }) };

/** On an engine that keeps threads out of the list (shelf1): Snooze, with its times, and Tidy away. */
export const Shelves: Story = { args: { live: false }, parameters: mocked(SHELF) };

/** Snoozed: Unsnooze, saying when it would come back. */
export const Snoozed: Story = {
  args: { thread: { ...THREAD_WORKING, snoozed: { until: Date.now() + 7_200_000, at: Date.now() } }, live: false },
  parameters: mocked({ store: { ...SHELF.store, threads: [{ ...THREAD_WORKING, snoozed: { until: Date.now() + 7_200_000, at: Date.now() } }] } }),
};

/** An engine without pins or branch merges: no Pin, Merge a branch or Delete. */
export const OlderEngine: Story = { parameters: mocked({ store: { status: SAMPLE_STATUS, openInApps: [] } }) };
