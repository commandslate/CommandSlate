import type { Meta, StoryObj } from "@storybook/react-vite";
import { fn } from "storybook/test";

import { mocked } from "../../../../.storybook/mocks/index.ts";
import { API, inThreadList, listed, MANY_ARCHIVED, sidebarStore, THREAD_ARCHIVED, WEB } from "../../../../.storybook/samples/sidebar.tsx";
import type { ThreadListRow, ThreadRecord } from "../../../engine/wire.ts";
import { presetLayout } from "../rowLayout.ts";
import { ArchiveFold } from "./ArchiveFold.tsx";

const DAY = 24 * 60 * 60 * 1000;
const daysAgo = (days: number, hours = 0) => new Date(Date.now() - days * DAY - hours * 60 * 60 * 1000).toISOString();

/** Archived across the groups, so the open Archive shows each label. */
const SPREAD: ThreadRecord[] = [THREAD_ARCHIVED, ...MANY_ARCHIVED.slice(0, 9)].map((t, i) => ({
  ...t,
  archivedAt: daysAgo([0, 0, 1, 3, 5, 12, 20, 45, 90, 200][i] ?? 0, i + 1),
}));

const ARCHIVED = SPREAD.slice(0, 4);

const SPARE = { createdAt: daysAgo(9), lastActiveAt: daysAgo(1), archivedAt: daysAgo(0, 1) };
const cut = (folder: string, branch: string) => ({ folder, path: `${folder}-worktree`, branch, provenance: "created" as const });

/** Archived threads that each lack something else: a branch, a provider, a title, or all of it. */
const SPARSE: ThreadRecord[] = [
  { ...SPARE, id: "a-full", title: "Structured logging", provider: "claude", folders: [API], worktrees: [cut(API, "feature/structured-logging")], workedMs: 7_200_000 },
  { ...SPARE, id: "a-merged", title: "Rate limit the public endpoints", provider: "codex", folders: [API, WEB], worktrees: [cut(API, "fix/rate-limit-public-endpoints"), cut(WEB, "fix/rate-limit-public-endpoints")] },
  { ...SPARE, id: "a-no-branch", title: "Why is the build slow?", provider: "claude", folders: [WEB] },
  { ...SPARE, id: "a-no-repo", title: "Plan the launch week", provider: "grok" },
  { ...SPARE, id: "a-no-provider", title: "Tidy the README", folders: [API], worktrees: [cut(API, "docs/readme")] },
  { ...SPARE, id: "a-title-only", title: "A long title from before anything else about a thread was kept" },
  { ...SPARE, id: "a-untitled", provider: "claude" },
  { id: "a-bare", archivedAt: SPARE.archivedAt },
].map((t, i) => ({ ...t, archivedAt: daysAgo([0, 0, 0, 1, 2, 5, 20, 90][i] ?? 0, i) }));

const SPARSE_ROWS: ThreadListRow[] = SPARSE.slice(0, 5).map((t, i) => ({
  id: t.id,
  group: "archived",
  working: false,
  waitingOnYou: false,
  questions: 0,
  hasChanges: false,
  inReview: false,
  merged: i === 1,
  status: i === 1 ? { kind: "merged" } : { kind: "worked", millis: t.workedMs ?? 0 },
  ...(i === 0 ? { git: { changed: 0, added: 248, deleted: 31, ahead: 1, behind: 0, behindBase: 0, conflictFiles: [] } } : {}),
}));

/**
 * The Archive, its own fold at the thread list's foot. Its
 * bar toggles `showArchived` in the store and takes a dragged thread to
 * archive it; hover it for close all. Open, it searches once there are six or
 * more, groups by when each was archived, and each row restores or closes on hover.
 */
const meta = {
  title: "Sidebar/Archive",
  component: ArchiveFold,
  decorators: [inThreadList],
  parameters: mocked({ store: sidebarStore() }),
  args: { threads: ARCHIVED, dragging: false, onDrop: fn(), onCloseAll: fn(), onDrag: fn() },
  argTypes: { dragging: { control: "boolean" }, subThreads: { table: { disable: true } } },
} satisfies Meta<typeof ArchiveFold>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Folded, as it starts: its bar and count. */
export const Folded: Story = {};

/** Open: the archived threads under its bar. */
export const Open: Story = { parameters: mocked({ store: sidebarStore({ showArchived: true }) }) };

/** Open with enough archived to search, grouped Today through Older. */
export const Grouped: Story = {
  args: { threads: SPREAD, subThreads: new Map([[SPREAD[0]!.id, [MANY_ARCHIVED[20]!, MANY_ARCHIVED[21]!]]]) },
  parameters: mocked({ store: sidebarStore({ showArchived: true }) }),
};

/** Threads with details missing: every row keeps the same height and the same edges. */
export const MissingDetails: Story = {
  args: { threads: SPARSE },
  parameters: mocked({ store: sidebarStore({ ...listed(SPARSE_ROWS), showArchived: true }) }),
};

/** The same threads where the list's rows are set to one line. */
export const MissingDetailsOneLine: Story = {
  args: { threads: SPARSE },
  parameters: mocked({ store: sidebarStore({ ...listed(SPARSE_ROWS), showArchived: true, settings: { threadRows: { ...presetLayout("oneLine", "comfortable"), v: 2 } } }) }),
};

/** More than one page archived: the list ends in Show more. */
export const ShowMore: Story = { args: { threads: MANY_ARCHIVED }, parameters: mocked({ store: sidebarStore({ showArchived: true }) }) };

/** A thread is dragged: the bar asks for it and tints while it is over. */
export const Dragging: Story = { args: { dragging: true } };

/** Nothing archived yet, a thread dragged: the bar still takes it. */
export const EmptyWhileDragging: Story = { args: { threads: [], dragging: true } };
