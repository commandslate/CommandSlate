import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, userEvent, within } from "storybook/test";

import type { ThreadLanding } from "../../../engine/wire.ts";
import { LandedCard } from "./LandedCard.tsx";

const now = Date.now();

const merged: ThreadLanding = {
  repo: "command-slate",
  in: "origin/main",
  commit: "e1f1c58",
  sha: "e1f1c582d0b9a1c4f3e2d1c0b9a8f7e6d5c4b3a2",
  subject: "Merge branch 'docs/plugin-page-pitfalls' into 'main'",
  at: now - 12 * 60_000,
  tags: ["v0.4.25-stable"],
};

const meta = {
  title: "Chat/LandedCard",
  component: LandedCard,
  parameters: { layout: "padded" },
  args: { landings: [merged], now, onOpenCommit: fn(), onOpenPipelines: fn() },
} satisfies Meta<typeof LandedCard>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Merged and released: the tag under the merge commit, its pipeline done, so no pipeline line. */
export const Released: Story = {
  args: { landings: [{ ...merged, pipelines: [{ tag: "v0.4.25-stable", state: "passed", jobs: 5, done: 5 }] }] },
  play: async ({ canvasElement, args }) => {
    const card = within(canvasElement);
    await expect(card.getByText("Landed on main")).toBeVisible();
    await expect(card.getByText("v0.4.25-stable")).toBeVisible();
    await expect(canvasElement.querySelector("[data-action=view-tag-pipeline]")).toBeNull();
    await userEvent.click(card.getByText("Open in Source Control"));
    await expect(args.onOpenCommit).toHaveBeenCalledWith(merged.sha);
  },
};

/** The release pipeline still running: shown under its tag, with View pipeline. */
export const ReleaseRunning: Story = {
  args: { landings: [{ ...merged, pipelines: [{ tag: "v0.4.25-stable", state: "running", jobs: 5, done: 2 }] }] },
  play: async ({ canvasElement, args }) => {
    const card = within(canvasElement);
    await expect(card.getByText("Pipeline running · 2 of 5 jobs done")).toBeVisible();
    await userEvent.click(card.getByText("View pipeline"));
    await expect(args.onOpenPipelines).toHaveBeenCalled();
  },
};

/** What comes next: the thread archived, its work done. */
export const NextSteps: Story = {
  args: { onArchive: fn() },
  play: async ({ canvasElement, args }) => {
    const card = within(canvasElement);
    await expect(card.queryByText("Start next change")).toBeNull();
    await userEvent.click(card.getByText("Archive"));
    await expect(args.onArchive).toHaveBeenCalled();
  },
};

/** Squashed in: no merge commit to open, so no link. */
export const Squashed: Story = {
  args: { landings: [{ repo: "command-slate", in: "main" }] },
  play: async ({ canvasElement }) => {
    await expect(within(canvasElement).getByText("Squashed into main")).toBeVisible();
    await expect(canvasElement.querySelector("[data-action=open-landing-commit]")).toBeNull();
  },
};

/** Two repos landed. */
export const TwoRepos: Story = {
  args: { landings: [merged, { repo: "approach-plugin", in: "main", commit: "6dfade5", sha: "6dfade5aa", subject: "chore: release 2.1.0", at: now - 30 * 60_000, tags: [] }] },
};
