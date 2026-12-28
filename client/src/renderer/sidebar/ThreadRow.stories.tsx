import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fireEvent, fn, userEvent, within } from "storybook/test";

import { mocked } from "../../../.storybook/mocks/index.ts";
import { withPointsPlugin } from "../../../.storybook/samples/plugins.tsx";
import { l10n } from "../l10n.ts";
import {
  ACME,
  inThreadList,
  listed,
  sidebarStore,
  THREAD_ARCHIVED,
  THREAD_CONFLICTS,
  THREAD_IDLE,
  THREAD_LONG,
  THREAD_MULTI,
  THREAD_NEEDS_YOU,
  THREAD_PINNED,
  THREAD_ROWS,
  THREAD_WORKING,
  withOverlaps,
} from "../../../.storybook/samples/sidebar.tsx";
import { ROW_PRESETS } from "./rowLayout.ts";
import { ThreadRow } from "./ThreadRow.tsx";

const row = (canvas: HTMLElement) => canvas.querySelector<HTMLElement>("[data-thread]")!;

/**
 * Hover a row for its card, right-click for its menu, double-click to
 * rename. Its work and ticket come from the store; the card asks the
 * engine for the model, answered here as Opus.
 */
const meta = {
  title: "Sidebar/ThreadRow",
  component: ThreadRow,
  decorators: [inThreadList],
  parameters: mocked({
    store: sidebarStore(),
    bridge: { ask: { threadTuning: () => ({ type: "tuning", provider: "claude", model: "opus", picked: true }) } },
  }),
  args: { thread: THREAD_WORKING, current: false, live: false, onDrag: fn() },
  argTypes: { current: { control: "boolean" }, live: { control: "boolean" } },
} satisfies Meta<typeof ThreadRow>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Its repo's colour on the rail, its title, the ticket it works and its uncommitted changes. */
export const Default: Story = {};

/** On a turn: the title shimmers beside a pulsing dot. */
export const Working: Story = { args: { live: true } };

export const Current: Story = { args: { current: true } };

/** What the agent waits on stands in the status line, with the waiting light. */
export const NeedsYou: Story = { args: { thread: THREAD_NEEDS_YOU, live: true } };

/** Two repos, a band of each colour on the rail; committed and clean: ready, and a done ticket the list no longer shows. */
export const ReadyInTwoRepos: Story = { args: { thread: THREAD_MULTI } };

/** Its base moved on and conflicts with it: the row says the time it worked, the hover card the conflict. */
export const Conflicts: Story = { args: { thread: THREAD_CONFLICTS } };

/** [count] watches running on [THREAD_IDLE] off its turn, the longest the deploy log's: working, as the engine lists it. */
const watchingStore = (count: number, agents?: number) => {
  const since = Date.now() - 4 * 60_000;
  const rows = THREAD_ROWS.map((r) => (r.id === THREAD_IDLE.id ? { ...r, group: "working" as const, working: true, watching: { count, ...(agents ? { agents } : {}), label: "deploy log", since } } : r));
  return mocked({ store: sidebarStore(listed(rows)) });
};

/** Off its turn with a monitor running: working (the spinner and the working colour), its line saying what it watches. */
export const Watching: Story = { args: { thread: THREAD_IDLE, live: true }, parameters: watchingStore(1) };

/** Several watches: the count, named by the longest running. */
export const WatchingSeveral: Story = { args: { thread: THREAD_IDLE, live: true }, parameters: watchingStore(2) };

/** Off its turn with sub-agents still at work: how many, and for how long. */
export const AgentsWorking: Story = { args: { thread: THREAD_IDLE, live: true }, parameters: watchingStore(2, 2) };

/** An older engine's watch: a watching status, not working; the row reads it as working all the same. */
export const WatchingOlderEngine: Story = {
  args: { thread: THREAD_IDLE, live: true },
  parameters: (() => {
    const since = Date.now() - 4 * 60_000;
    const watching = { count: 1, label: "deploy log", since };
    const rows = THREAD_ROWS.map((r) =>
      r.id === THREAD_IDLE.id ? { ...r, group: "recent" as const, working: false, watching, status: { kind: "watching" as const, count: 1, text: "deploy log", since } } : r,
    );
    return mocked({ store: sidebarStore(listed(rows)) });
  })(),
};

/** [THREAD_WORKING] meeting other open threads (olap1), as the radar says. */
const overlapStore = (overlaps: Parameters<typeof withOverlaps>[1], checkedAgoMs?: number) =>
  mocked({
    store: sidebarStore(listed(withOverlaps(THREAD_WORKING.id, overlaps, checkedAgoMs))),
    bridge: { ask: { threadTuning: () => ({ type: "tuning", provider: "claude", model: "opus", picked: true }) } },
  });

/** Another thread changes the same files and they merge clean: a quiet ring by the title. */
export const OverlapClean: Story = {
  parameters: overlapStore([{ threadId: THREAD_LONG.id, kind: "overlap", files: ["api/src/limits.rs", "api/src/router.rs"] }]),
};

/** Merging it with another thread would conflict: a warning mark by the title. A click opens that thread. */
export const OverlapConflict: Story = {
  parameters: overlapStore([
    { threadId: THREAD_PINNED.id, kind: "conflict", files: ["api/src/router.rs"] },
    { threadId: THREAD_LONG.id, kind: "overlap", files: ["api/src/limits.rs"] },
  ]),
};

/** The hover card names each thread it meets with the files, and when the radar last looked, here a while ago. */
export const OverlapHoverCard: Story = {
  parameters: overlapStore(
    [
      { threadId: THREAD_PINNED.id, kind: "conflict", files: ["api/src/router.rs"] },
      { threadId: THREAD_LONG.id, kind: "overlap", files: ["api/src/limits.rs", "api/src/router.rs", "api/Cargo.toml", "api/src/main.rs"] },
    ],
    25 * 60_000,
  ),
  play: async ({ canvasElement }) => {
    await userEvent.hover(row(canvasElement));
  },
};

/** A title past the row's width and a diff shortened to `26k` and `3M`. */
export const LongTitleAndHugeDiff: Story = { args: { thread: THREAD_LONG } };

/** No title yet, nothing changed: the time it has worked. */
export const Untitled: Story = { args: { thread: THREAD_IDLE } };

/** Pinned, its PR open with a check failing: the red dot by the title, the PR word opens it. */
export const Pinned: Story = { args: { thread: THREAD_PINNED } };

/** Its archive button brings it back. */
export const Archived: Story = { args: { thread: THREAD_ARCHIVED } };

/** One folder is every row's repo, so the repo line is left out. */
export const OneFolderWorkspace: Story = {
  parameters: mocked({ store: sidebarStore({ workspaces: [{ ...ACME, folders: [ACME.folders[0]!] }] }) }),
};

/** The card it opens on a resting pointer. */
export const HoverCardOpen: Story = {
  args: { live: true },
  play: async ({ canvasElement }) => {
    await userEvent.hover(row(canvasElement));
  },
};

/** The right-click menu, with pin, merge and delete on. */
export const ContextMenu: Story = {
  args: { live: true },
  play: async ({ canvasElement }) => {
    const target = row(canvasElement);
    const box = target.getBoundingClientRect();
    fireEvent.contextMenu(target, { clientX: box.left + 40, clientY: box.top + 20 });
  },
};

/** An installed plugin's items after the app's own, under its name, and its button on the row while it is pointed at. */
export const ContextMenuWithPlugin: Story = {
  args: { live: true },
  decorators: [withPointsPlugin],
  play: async ({ canvasElement }) => {
    const target = row(canvasElement);
    await expect(within(canvasElement).getByRole("button", { name: l10n.plugins.points.button("Flag for standup", "Standup") })).toBeInTheDocument();
    const box = target.getBoundingClientRect();
    fireEvent.contextMenu(target, { clientX: box.left + 40, clientY: box.top + 20 });
    const menu = within(document.body);
    await userEvent.click(await menu.findByText("Standup"));
    await expect(await menu.findByText("Add to standup")).toBeInTheDocument();
    await expect(menu.getByText("Mark as a blocker")).toBeInTheDocument();
  },
};

/** A double click renames it in place. */
export const Renaming: Story = {
  play: async ({ canvasElement }) => {
    await userEvent.dblClick(row(canvasElement));
  },
};

/** The list's rows in its order, each state once. */
export const List: Story = {
  parameters: { controls: { disable: true } },
  render: (args) => (
    <div style={{ display: "grid" }}>
      <ThreadRow thread={THREAD_NEEDS_YOU} current={false} live onDrag={args.onDrag} />
      <ThreadRow thread={THREAD_WORKING} current live onDrag={args.onDrag} />
      <ThreadRow thread={THREAD_PINNED} current={false} live={false} onDrag={args.onDrag} />
      <ThreadRow thread={THREAD_MULTI} current={false} live={false} onDrag={args.onDrag} />
      <ThreadRow thread={THREAD_CONFLICTS} current={false} live={false} onDrag={args.onDrag} />
      <ThreadRow thread={THREAD_LONG} current={false} live={false} onDrag={args.onDrag} />
      <ThreadRow thread={THREAD_IDLE} current={false} live={false} onDrag={args.onDrag} />
    </div>
  ),
};

/** A paired computer (env1), connected. */
const LAPTOP = { id: "env-laptop", name: "Linux Laptop", deviceId: "dev-1", pinnedCert: "ab".repeat(32), routes: [{ kind: "lan", host: "192.168.1.20", port: 47221 }], state: "ready" as const };
const onLaptop = (threadId: string) => ({ [threadId]: { environmentId: LAPTOP.id, workspaceDir: "/home/sample/.local/share/commandslate/workspaces/acme-1", hostName: LAPTOP.name } });

/** Its agent, worktrees and terminals are on a paired computer: the row says which under the title. */
export const OnAnotherComputer: Story = {
  args: { thread: THREAD_WORKING, live: true },
  parameters: mocked({ store: sidebarStore({ environments: [LAPTOP], remoteThreadHosts: onLaptop(THREAD_WORKING.id) }) }),
};

/** That computer is off or out of reach: the row dims and says so, and comes back when it does. */
export const HostOffline: Story = {
  args: { thread: THREAD_WORKING },
  parameters: mocked({ store: sidebarStore({ environments: [{ ...LAPTOP, state: "offline" as const }], remoteThreadHosts: onLaptop(THREAD_WORKING.id) }) }),
};

/** Moving to this computer (tmove1): the row says so until the thread is here. */
export const MovingHere: Story = {
  args: { thread: THREAD_WORKING },
  parameters: mocked({ store: sidebarStore({ environments: [LAPTOP], remoteThreadHosts: onLaptop(THREAD_WORKING.id), threadMoves: { [THREAD_WORKING.id]: { to: "local" } } }) }),
};

/** Asked to move once its agent's turn ends: the row says where it goes and that it waits. */
export const WaitingToMove: Story = {
  args: { thread: THREAD_WORKING, live: true },
  parameters: mocked({ store: sidebarStore({ environments: [LAPTOP], threadMoves: { [THREAD_WORKING.id]: { to: LAPTOP.id, waiting: true } } }) }),
};

/** A move left unfinished (its window went away part way): the record still says where it was going. */
export const MoveLeftUnfinished: Story = {
  args: { thread: { ...THREAD_WORKING, moving: { moveId: "mv-1", to: "Linux Laptop", at: new Date().toISOString() } } },
};

/** Threads here beside threads on the laptop, one of them waiting on an answer given from this computer. */
export const ListWithAnotherComputer: Story = {
  ...List,
  parameters: {
    ...List.parameters,
    ...mocked({ store: sidebarStore({ environments: [LAPTOP], remoteThreadHosts: { ...onLaptop(THREAD_NEEDS_YOU.id), ...onLaptop(THREAD_MULTI.id) } }) }),
  },
};

/** Laid out in Settings > Sidebar: the state and model over the title, the repo, branch and PR under it, packed tight. */
export const CustomLayout: Story = {
  ...List,
  parameters: mocked({ store: sidebarStore({ settings: { threadRows: { lines: ROW_PRESETS.detailed, density: "compact" } } }) }),
};

/** A fork: the thread it was forked from on a line under its title, by that thread's title now. */
export const Fork: Story = {
  args: { thread: { ...THREAD_WORKING, id: "t-rate-limit-fork", title: "Rate limit the public API (fork)", forkedFrom: { threadId: THREAD_WORKING.id, title: "Rate limit the API" } } },
};

/** No branch cut yet: one line whatever the layout, what would go under the title after it. */
export const NewThread: Story = {
  args: { thread: { id: "t-new", title: "New thread", provider: "claude", forkedFrom: { threadId: THREAD_WORKING.id, title: "Rate limit the API" } } },
};

/** A coordinator: the roll-up says what its sub-threads, drawn under it, are doing, in the waiting light while one needs you. */
export const Coordinator: Story = {
  args: { thread: THREAD_WORKING, live: true, groupSize: 5, groupWorking: 3, groupNeedsYou: 1 },
};

/** Every sub-thread quiet: the roll-up only counts them. */
export const CoordinatorQuiet: Story = { args: { thread: THREAD_IDLE, groupSize: 2, groupWorking: 0, groupNeedsYou: 0 } };

export const BothThemes: Story = { ...List, parameters: { ...List.parameters, layout: "fullscreen" }, globals: { theme: "side-by-side" } };

/** [THREAD_IDLE] with no agent up, and when [closing], Close session putting it to sleep. */
const sleepStore = (asleep: boolean, closing: boolean) =>
  mocked({ store: sidebarStore({ ...listed(THREAD_ROWS.map((r) => (r.id === THREAD_IDLE.id ? { ...r, asleep } : r))), puttingToSleep: closing ? [THREAD_IDLE.id] : [] }) });

/** No agent up: a moon by the title; the next message wakes it. */
export const Asleep: Story = { args: { thread: THREAD_IDLE }, parameters: sleepStore(true, false) };

/** Close session pressed: the moon pulses in the accent until the engine says it sleeps. */
export const PuttingToSleep: Story = { args: { thread: THREAD_IDLE }, parameters: sleepStore(false, true) };
