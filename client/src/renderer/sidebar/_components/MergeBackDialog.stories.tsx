import type { Meta, StoryObj } from "@storybook/react-vite";
import { fn } from "storybook/test";

import { FORK, PARENT, sideStore } from "../../../../.storybook/fixtures/side.ts";
import { mocked, type AskHandler } from "../../../../.storybook/mocks/index.ts";
import { MergeBackDialog } from "./MergeBackDialog.tsx";

const SUMMARY = "The sqlite cache works and survives a restart. It is behind the same `SessionCache` interface as the map, and committed on this fork's branch.";

const summaryOf =
  (summary: string): AskHandler<"forkSummary"> =>
  () => ({ type: "forkSummary", summary });

/**
 * Merges a fork back into the thread it was forked from: a summary, started
 * from the fork's last reply and the operator's to edit, added to that
 * thread as one message.
 */
const meta = {
  title: "Sidebar/MergeBackDialog",
  component: MergeBackDialog,
  parameters: { layout: "fullscreen", ...mocked({ store: sideStore({ threadId: FORK.id }), bridge: { ask: { forkSummary: summaryOf(SUMMARY) } } }) },
  args: { thread: FORK, onClose: fn() },
} satisfies Meta<typeof MergeBackDialog>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};

/** The engine has not answered with the fork's last reply yet. */
export const Reading: Story = { parameters: mocked({ bridge: { ask: { forkSummary: () => undefined } } }) };

/** The fork's agent has said nothing since the fork: the summary is the operator's to write. */
export const NoReplyYet: Story = { parameters: mocked({ bridge: { ask: { forkSummary: summaryOf("") } } }) };

/** Merged back before: merging again adds another message. */
export const MergedBackBefore: Story = { args: { thread: { ...FORK, mergedBackAt: "2026-11-27T15:10:00.000Z" } } };

/** The thread it was forked from has been deleted, so there is nowhere to merge back to. */
export const ParentGone: Story = { parameters: mocked({ store: sideStore({ threadId: FORK.id, threads: [FORK] }) }) };

/** The engine refuses the merge: the reason stays in the dialog. Press Merge Back. */
export const Refused: Story = {
  parameters: mocked({ bridge: { ask: { forkSummary: summaryOf(SUMMARY), mergeBackFork: () => ({ ok: false, reason: "The thread this was forked from is gone.", code: "unknownThread" }) } } }),
};
