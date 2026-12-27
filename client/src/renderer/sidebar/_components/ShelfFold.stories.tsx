import type { Meta, StoryObj } from "@storybook/react-vite";
import { fn } from "storybook/test";

import { mocked } from "../../../../.storybook/mocks/index.ts";
import { inThreadList, sidebarStore, THREAD_IDLE, THREAD_WORKING } from "../../../../.storybook/samples/sidebar.tsx";
import { ThreadRow } from "../ThreadRow.tsx";
import { ShelfFold } from "./ShelfFold.tsx";

const HOUR = 3_600_000;
const row = (thread: typeof THREAD_IDLE, says: string, live = false) => <ThreadRow key={thread.id} thread={thread} current={false} live={live} onDrag={fn()} shelfSays={says} />;

/**
 * Snoozed, or Tidied away (shelf1), at the thread list's foot. It is drawn
 * only while it holds a thread; one of the two, or the Archive, is open at a
 * time.
 */
const meta = {
  title: "Sidebar/ShelfFold",
  component: ShelfFold,
  decorators: [inThreadList],
  parameters: mocked({ store: sidebarStore() }),
  args: {
    shelf: "snoozed",
    count: 2,
    note: "Next: 17:15",
    children: [
      row({ ...THREAD_WORKING, snoozed: { until: Date.now() + 2 * HOUR, at: Date.now() } }, "Snoozed until 17:15", true),
      row({ ...THREAD_IDLE, title: "Tidy the README", snoozed: { until: Date.now() + 30 * HOUR, at: Date.now() } }, "Snoozed until tomorrow at 09:00"),
    ],
  },
  argTypes: { children: { table: { disable: true } } },
} satisfies Meta<typeof ShelfFold>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Folded, as it starts: its count, and when the next one comes back. */
export const Folded: Story = {};

/** Open: each row says when it comes back; one still working keeps working. */
export const Open: Story = { parameters: mocked({ store: sidebarStore({ openShelf: "snoozed" }) }) };

/** Tidied away: each row says why. */
export const Tidied: Story = {
  args: {
    shelf: "tidied",
    note: undefined,
    children: [
      row({ ...THREAD_IDLE, id: "t-a", title: "Rate limiter", tidied: { at: Date.now() - HOUR, why: "merged" } }, "Merged in #418"),
      row({ ...THREAD_IDLE, id: "t-b", title: "Tidy the README", tidied: { at: Date.now() - 50 * HOUR, why: "quiet", days: 30 } }, "Quiet for 30 days"),
    ],
  },
  parameters: mocked({ store: sidebarStore({ openShelf: "tidied" }) }),
};
