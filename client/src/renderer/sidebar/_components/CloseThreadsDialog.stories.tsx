import type { Meta, StoryObj } from "@storybook/react-vite";
import { fn } from "storybook/test";

import { mocked } from "../../../../.storybook/mocks/index.ts";
import { sidebarStore, SUB_THREADS, THREAD_COORDINATOR, THREAD_WORKING } from "../../../../.storybook/samples/sidebar.tsx";
import type { ThreadRemovalReply } from "../../../engine/wire.ts";
import { CloseThreadsDialog } from "./CloseThreadsDialog.tsx";

const reply = (threadId: string, subThreads: ThreadRemovalReply["subThreads"] = []): ThreadRemovalReply => ({ type: "threadRemoval", workspaceDir: "", threadId, unmerged: [], subThreads });
const under = SUB_THREADS.map((t) => ({ id: t.id, title: t.title ?? "", parentId: THREAD_COORDINATOR.id, depth: 1, unmerged: [] }));

/** The question before several threads close at once. */
const meta = {
  title: "Sidebar/CloseThreadsDialog",
  component: CloseThreadsDialog,
  parameters: {
    layout: "fullscreen",
    ...mocked({ store: sidebarStore(), bridge: { ask: { previewThreadRemoval: (b) => reply(b.threadId, b.threadId === THREAD_COORDINATOR.id ? under : []) } } }),
  },
  args: { threads: [THREAD_WORKING], onClose: fn() },
} satisfies Meta<typeof CloseThreadsDialog>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Plain threads: nothing else goes. */
export const Default: Story = {};

/** A coordinator and a thread: its sub-threads go too. */
export const WithSubThreads: Story = { args: { threads: [THREAD_COORDINATOR, THREAD_WORKING] } };

/** A sub-thread selected beside its coordinator is counted once, as selected. */
export const SubThreadAlsoSelected: Story = { args: { threads: [THREAD_COORDINATOR, SUB_THREADS[0]!] } };

/** Unmerged work in one sub-thread. */
export const UnmergedWork: Story = {
  args: { threads: [THREAD_COORDINATOR] },
  parameters: mocked({
    bridge: { ask: { previewThreadRemoval: (b) => reply(b.threadId, [{ ...under[0]!, unmerged: [{ repo: "acme-api", branch: "feature/cart-api", ahead: 2, dirty: true }] }, ...under.slice(1)]) } },
  }),
};

/** Not answered yet. */
export const Loading: Story = { args: { threads: [THREAD_COORDINATOR] }, parameters: mocked({ bridge: { ask: { previewThreadRemoval: () => undefined } } }) };
