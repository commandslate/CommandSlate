import type { Meta, StoryObj } from "@storybook/react-vite";
import { fn } from "storybook/test";

import { mocked } from "../../../../.storybook/mocks/index.ts";
import { inThreadList, MANY_ARCHIVED, sidebarStore, THREAD_ARCHIVED } from "../../../../.storybook/samples/sidebar.tsx";
import type { ThreadRecord } from "../../../engine/wire.ts";
import { ArchiveFold } from "./ArchiveFold.tsx";

const DAY = 24 * 60 * 60 * 1000;
const daysAgo = (days: number, hours = 0) => new Date(Date.now() - days * DAY - hours * 60 * 60 * 1000).toISOString();

/** Archived across the groups, so the open Archive shows each label. */
const SPREAD: ThreadRecord[] = [THREAD_ARCHIVED, ...MANY_ARCHIVED.slice(0, 9)].map((t, i) => ({
  ...t,
  archivedAt: daysAgo([0, 0, 1, 3, 5, 12, 20, 45, 90, 200][i] ?? 0, i + 1),
}));

const ARCHIVED = SPREAD.slice(0, 4);

/**
 * The Archive, its own fold at the thread list's foot under Elsewhere. Its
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

/** More than one page archived: the list ends in Show more. */
export const ShowMore: Story = { args: { threads: MANY_ARCHIVED }, parameters: mocked({ store: sidebarStore({ showArchived: true }) }) };

/** A thread is dragged: the bar asks for it and tints while it is over. */
export const Dragging: Story = { args: { dragging: true } };

/** Nothing archived yet, a thread dragged: the bar still takes it. */
export const EmptyWhileDragging: Story = { args: { threads: [], dragging: true } };
