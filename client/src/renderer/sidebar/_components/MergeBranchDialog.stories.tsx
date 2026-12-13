import type { Meta, StoryObj } from "@storybook/react-vite";
import { fn, userEvent } from "storybook/test";

import { mocked, type AskHandler } from "../../../../.storybook/mocks/index.ts";
import { sidebarStore, THREAD_WORKING } from "../../../../.storybook/samples/sidebar.tsx";
import { MergeBranchDialog } from "./MergeBranchDialog.tsx";

const hoursAgo = (hours: number) => Math.floor((Date.now() - hours * 3_600_000) / 1000);

const BRANCHES = [
  { name: "main", isBase: true, lastCommitAt: hoursAgo(1), subject: "Merge the sign-in redesign" },
  { name: "cs/webhook-retry", isBase: false, lastCommitAt: hoursAgo(3), subject: "Back off exponentially between webhook attempts" },
  { name: "cs/billing", isBase: false, lastCommitAt: hoursAgo(5), subject: "Retry a declined card once before failing" },
  { name: "cs/shared-types", isBase: false, lastCommitAt: hoursAgo(26), subject: "Move the order types into a shared package" },
  { name: "cs/sign-in", isBase: false, lastCommitAt: hoursAgo(30), subject: "Drop the old sign-in form" },
  { name: "feature/merged-long-ago", isBase: false, lastCommitAt: hoursAgo(24 * 42), subject: "chore(release): 0.106.5" },
  { name: "release/2.4", isBase: false, lastCommitAt: hoursAgo(24 * 9), subject: "Bump the version to 2.4.0" },
  { name: "spike/queue-dashboard-with-a-long-branch-name-that-runs-on", isBase: false, subject: "" },
];

const candidates =
  (branches: typeof BRANCHES): AskHandler<"mergeCandidates"> =>
  () => ({ type: "mergeCandidates", branch: "cs/rate-limit", branches });

const typeInSearch = (text: string) => async ({ canvasElement }: { canvasElement: HTMLElement }) => {
  const search = await new Promise<HTMLInputElement>((found) => {
    const look = () => {
      const field = canvasElement.ownerDocument.querySelector<HTMLInputElement>("[data-action=merge-branch-search]");
      if (field) found(field);
      else requestAnimationFrame(look);
    };
    look();
  });
  await userEvent.type(search, text);
};

/**
 * Picks the threads to merge into a thread: the other open threads, by title,
 * among the engine's `mergeCandidates`. Local branches no open thread works on
 * (`main`, `release/2.4`, one merged weeks ago) are not offered. Click or Space
 * ticks; Merge hands the ticked threads to this thread's agent, in order.
 */
const meta = {
  title: "Sidebar/MergeBranchDialog",
  component: MergeBranchDialog,
  parameters: { layout: "fullscreen", ...mocked({ store: sidebarStore(), bridge: { ask: { mergeCandidates: candidates(BRANCHES) } } }) },
  args: { thread: THREAD_WORKING, onClose: fn() },
} satisfies Meta<typeof MergeBranchDialog>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};

/** A title or branch match ranks ahead of a match in the last commit's subject. */
export const Filtered: Story = { play: typeInSearch("retry") };

/** Only loose local branches, no open thread among them: nothing to offer. */
export const NoOpenThreads: Story = { parameters: mocked({ bridge: { ask: { mergeCandidates: candidates(BRANCHES.filter((b) => !b.name.startsWith("cs/"))) } } }) };

export const NoMatch: Story = { play: typeInSearch("nothing-like-this") };

/** An integration thread taking three threads: each row shows the order it merges in. */
export const SeveralTicked: Story = {
  play: async ({ canvasElement }) => {
    const doc = canvasElement.ownerDocument;
    for (const name of ["cs/shared-types", "cs/webhook-retry", "cs/sign-in"]) {
      const row = await new Promise<HTMLElement>((found) => {
        const look = () => {
          const el = doc.querySelector<HTMLElement>(`[data-merge-branch="${name}"]`);
          if (el) found(el);
          else requestAnimationFrame(look);
        };
        look();
      });
      await userEvent.click(row);
    }
  },
};

/** The repo has no other branch. */
export const NoBranches: Story = { parameters: mocked({ bridge: { ask: { mergeCandidates: candidates([]) } } }) };

/** The engine has not answered: no list yet, Merge off. */
export const Reading: Story = { parameters: mocked({ bridge: { ask: { mergeCandidates: () => undefined } } }) };

export const Refused: Story = {
  parameters: mocked({ bridge: { ask: { mergeCandidates: () => ({ ok: false, reason: "The worktree for acme-api is missing." }) } } }),
};
