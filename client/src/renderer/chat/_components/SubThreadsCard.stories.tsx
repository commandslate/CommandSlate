import type { Meta, StoryObj } from "@storybook/react-vite";
import { fn, userEvent } from "storybook/test";

import { SubThreadsCard, type SubThreadView } from "./SubThreadsCard.tsx";

const now = Date.now();
const iso = (agoMs: number) => new Date(now - agoMs).toISOString();
const wt = (branch: string) => [{ folder: "/repos/command-slate", path: `/wt/${branch}`, branch, provenance: "created" as const }];

const card: SubThreadView = {
  thread: { id: "t-a1", title: "Sub-thread status card", provider: "claude", parentId: "t-c1", createdAt: iso(14 * 60_000), worktrees: wt("feature/sub-thread-status-card") },
  state: "working",
  model: "Opus 5.5",
  activity: {
    now: "Bash: cargo test --lib cli_threads",
    lastEventAt: now - 20_000,
    failed: false,
    plan: [
      { text: "Engine cap", status: "completed" },
      { text: "Card", status: "inProgress" },
      { text: "Tests", status: "pending" },
    ],
  },
  added: 412,
  removed: 18,
};

const quiet: SubThreadView = {
  thread: { id: "t-b1", title: "Deliver sends immediately", provider: "codex", parentId: "t-c1", createdAt: iso(31 * 60_000), worktrees: wt("feature/deliver-coordinator-sends-immediately") },
  state: "working",
  model: "GPT-5.5",
  activity: { now: "Reading server.rs", lastEventAt: now - 4 * 60_000, failed: false },
  added: 88,
  removed: 21,
};

const done: SubThreadView = {
  thread: {
    id: "t-d1",
    title: "Fix misrouted messages",
    provider: "claude",
    parentId: "t-c1",
    createdAt: iso(52 * 60_000),
    lastWorkedAt: iso(9 * 60_000),
    worktrees: wt("feature/fix-coordinator-misrouted-messages"),
    report: "Done. Branch feature/fix-coordinator-misrouted-messages. cargo test passes.",
    lastReport:
      "Done. Branch feature/fix-coordinator-misrouted-messages.\nBuild: cargo build ok.\nTests: cargo test, 457 passed.\nChanged cli_threads.rs addressed_thread.\nAdded two tests.\nNotes: the sender prefix now names the thread id.\nNothing else changed.",
  },
  state: "done",
  model: "Opus 5.5",
  activity: { failed: false },
  added: 64,
  removed: 9,
};

const failed: SubThreadView = {
  ...done,
  thread: { ...done.thread, id: "t-f1", title: "Land the group", lastReport: "Failed: npm test, 2 failing in chatSync.test.ts." },
  state: "failed",
};

/** One card for a coordinator's sub-threads, pinned over the composer while any works. */
const meta = {
  title: "Chat/SubThreadsCard",
  component: SubThreadsCard,
  args: { views: [card, quiet, done], now, onOpen: fn(), onMessage: fn(async () => null) },
  decorators: [
    (Story) => (
      <div style={{ maxWidth: 900 }}>
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof SubThreadsCard>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Two working (one quiet for four minutes) and one done; no land plan yet. */
export const Running: Story = {};

/** Every state, and a land plan that found conflicts. */
export const EveryState: Story = {
  args: {
    views: [card, { ...card, thread: { ...card.thread, id: "t-n1", title: "Needs a tool approval" }, state: "needsApproval" }, { ...done, thread: { ...done.thread, id: "t-w1", reportedAt: iso(60_000), lastReport: "Blocked: needs the API repo." }, state: "waitingOnCoordinator" }, done, failed, { ...done, thread: { ...done.thread, id: "t-s1", title: "Stopped early", lastReport: undefined, report: undefined }, state: "stopped" }],
    landCheck: { conflicts: 2, checkedAt: iso(5 * 60_000) },
  },
};

const merged = (view: SubThreadView, id: string, title: string): SubThreadView => ({
  ...view,
  thread: {
    ...view.thread,
    id,
    title,
    coordinatorMerge: {
      state: "merged",
      at: iso(60_000),
      repos: [{ repo: "command-slate", branch: "feature/x", into: "feature/lead", outcome: "merged", message: "command-slate: merged feature/x into feature/lead." }],
    },
  },
});

/** Work merged into the coordinator's branch as each finished, and one sent back with a conflict. */
export const MergedIntoCoordinator: Story = {
  args: {
    views: [
      merged(done, "t-m1", "Fix misrouted messages"),
      merged(done, "t-m2", "Deliver sends immediately"),
      {
        ...card,
        thread: {
          ...card.thread,
          id: "t-m3",
          coordinatorMerge: {
            state: "conflicted",
            at: iso(30_000),
            repos: [{ repo: "command-slate", branch: "feature/y", into: "feature/lead", outcome: "conflicted", message: "command-slate: feature/y conflicts with feature/lead in server.rs.", files: ["server.rs"] }],
          },
        },
      },
    ],
    landCheck: { conflicts: 0, checkedAt: iso(60_000) },
  },
};

const titles = { "t-c1": "Coordinator: sub-thread work", [card.thread.id]: card.thread.title!, [quiet.thread.id]: quiet.thread.title!, [done.thread.id]: done.thread.title! };
const order = (ids: string[], conflicts: number, givenConflicts: number) => ({ threadIds: ids, conflicts, givenConflicts, capped: false, changed: true });

/** The land plan found another order with fewer predicted conflicts (olap1): the order, why, and Use this order. Advisory only. */
export const SuggestedOrder: Story = {
  args: {
    views: [card, quiet, done],
    landCheck: { conflicts: 1, checkedAt: iso(2 * 60_000), suggestedOrder: order(["t-c1", done.thread.id, card.thread.id, quiet.thread.id], 0, 1) },
    titles,
    onUseOrder: fn(async () => {}),
  },
};

/** The suggested order already taken: the button says so and waits for the next plan. */
export const SuggestedOrderInUse: Story = {
  args: {
    ...SuggestedOrder.args,
    landOrder: ["t-c1", done.thread.id, card.thread.id, quiet.thread.id],
  },
};

/** The current order is already the one with the fewest predicted conflicts: said quietly, no button. */
export const SuggestedOrderSame: Story = {
  args: { views: [card, quiet, done], landCheck: { conflicts: 0, checkedAt: iso(60_000), suggestedOrder: { ...order(["t-c1", card.thread.id], 0, 0), changed: false } }, titles },
};

/** A group over eight threads: the order is not searched and stays as given. */
export const SuggestedOrderCapped: Story = {
  args: { views: [card, quiet, done], landCheck: { conflicts: 3, checkedAt: iso(60_000), suggestedOrder: { ...order([], 3, 3), changed: false, capped: true } }, titles },
};

/** The group done, settled into the timeline, landing clean. */
export const Settled: Story = { args: { views: [done, failed], settled: true, landCheck: { conflicts: 0, checkedAt: iso(60_000) } } };

/** A row opened: its capped report, Show full report, Open thread and the message box. */
export const Opened: Story = {
  args: { views: [done] },
  play: async ({ canvasElement }) => userEvent.click(canvasElement.querySelector("[data-sub-thread-row] button")!),
};
