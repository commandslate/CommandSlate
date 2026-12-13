import type { Meta, StoryObj } from "@storybook/react-vite";
import { fn, userEvent } from "storybook/test";

import { mocked } from "../../../../.storybook/mocks/index.ts";
import { sidebarStore, SUB_THREADS, THREAD_ADOPTED, THREAD_COORDINATOR, THREAD_LONG, THREAD_WORKING } from "../../../../.storybook/samples/sidebar.tsx";
import type { RemovedSubThread, ThreadRemovalReply } from "../../../engine/wire.ts";
import { CloseThreadDialog } from "./CloseThreadDialog.tsx";

const press = (selector: string) => async ({ canvasElement }: { canvasElement: HTMLElement }) => {
  await userEvent.click(canvasElement.ownerDocument.querySelector<HTMLElement>(selector)!);
};

/** The engine's answer to previewThreadRemoval: by default a thread with nothing under it. */
const removal = (threadId: string, subThreads: RemovedSubThread[] = [], unmerged: ThreadRemovalReply["unmerged"] = []): ThreadRemovalReply => ({
  type: "threadRemoval",
  workspaceDir: "",
  threadId,
  unmerged,
  subThreads,
});
const subs = SUB_THREADS.map((t, i): RemovedSubThread => ({ id: t.id, title: t.title ?? "", parentId: i < 4 ? THREAD_COORDINATOR.id : SUB_THREADS[0]!.id, depth: i < 4 ? 1 : 2, unmerged: [] }));

/**
 * The question before a thread is closed for good. Confirm asks the engine
 * to `deleteThread`; with no answer here the dialog stays busy, which is how
 * the Busy story holds it.
 */
const meta = {
  title: "Sidebar/CloseThreadDialog",
  component: CloseThreadDialog,
  parameters: { layout: "fullscreen", ...mocked({ store: sidebarStore(), bridge: { ask: { previewThreadRemoval: (b) => removal(b.threadId) } } }) },
  args: { thread: THREAD_WORKING, onClose: fn() },
} satisfies Meta<typeof CloseThreadDialog>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Its history is kept unless asked; its one worktree goes. */
export const Default: Story = {};

/** With its history ticked to go, the button says so. */
export const DeleteHistory: Story = { play: press("[data-action=destroy-history]") };

/** An adopted workspace's thread: nothing of its own to delete, so no checkbox. */
export const Adopted: Story = { args: { thread: THREAD_ADOPTED } };

/** A long title, and worktrees in two repos. */
export const LongTitle: Story = { args: { thread: THREAD_LONG } };

/** Confirmed, the engine not answered yet. */
export const Busy: Story = { play: press("[data-action=confirm]") };

/** The engine refused; the reason stays on screen. */
export const Refused: Story = {
  parameters: mocked({ bridge: { ask: { deleteThread: () => ({ ok: false, reason: "The thread's agent did not stop in time." }) } } }),
  play: press("[data-action=confirm]"),
};

/** A coordinator: its sub-threads, at every depth, close with it. */
export const SeveralSubThreads: Story = {
  args: { thread: THREAD_COORDINATOR },
  parameters: mocked({ bridge: { ask: { previewThreadRemoval: (b) => removal(b.threadId, subs) } } }),
};

/** One sub-thread, and unmerged work on the thread and on a sub-thread. */
export const UnmergedWork: Story = {
  args: { thread: THREAD_COORDINATOR },
  parameters: mocked({
    bridge: {
      ask: {
        previewThreadRemoval: (b) =>
          removal(
            b.threadId,
            [{ ...subs[0]!, unmerged: [{ repo: "acme-api", branch: "feature/cart-api", ahead: 3, dirty: true }] }],
            [{ repo: "acme-web", branch: "feature/checkout", ahead: 1, dirty: false }],
          ),
      },
    },
  }),
};

/** The engine has not answered: the dialog works, and says it is checking. */
export const Loading: Story = { args: { thread: THREAD_COORDINATOR }, parameters: mocked({ bridge: { ask: { previewThreadRemoval: () => undefined } } }) };

/** An engine that refuses the request: sub-threads are counted from the list. */
export const CountedFromList: Story = {
  args: { thread: THREAD_COORDINATOR },
  parameters: mocked({ store: sidebarStore({ threads: [THREAD_COORDINATOR, ...SUB_THREADS] }), bridge: { ask: { previewThreadRemoval: () => ({ ok: false, reason: "Unknown request." }) } } }),
};
