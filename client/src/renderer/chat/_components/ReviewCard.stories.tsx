import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, within } from "storybook/test";

import { l10n } from "../../l10n.ts";
import { ReviewCard } from "./ReviewCard.tsx";

const SUMMARY = "Signed-in requests now use the **account** bucket, so they get 600 a minute; visitors keep 60.";
const HOW = "1. Sign in and send 100 requests in a minute: none is refused.\n2. Sign out and send 100: the 61st is refused with 429.";

/**
 * A thread agent's ticket_ready_for_review: ready for review or needs you to
 * test it, where the ticket went, the summary and how to test it.
 */
const meta = {
  title: "Chat/ToolCards/ReviewCard",
  component: ReviewCard,
  decorators: [(Story) => <div style={{ maxWidth: 760 }}>{Story()}</div>],
  args: { card: { kind: "readyForReview", review: { summary: SUMMARY, howToTest: HOW, status: "ok", ticket: "ENG-412", ticketStatus: "In Review", moved: true } } },
} satisfies Meta<typeof ReviewCard>;

export default meta;
type Story = StoryObj<typeof meta>;

/** The signal is going: its line says so. */
export const Sending: Story = {
  args: { card: { kind: "readyForReview", running: true, review: { summary: SUMMARY } } },
  play: async ({ canvasElement }) => {
    await expect(within(canvasElement).getByText(l10n.toolCards.readySending)).toBeVisible();
  },
};

/** Moved to review. */
export const Moved: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByText(l10n.toolCards.readyMoved("ENG-412", "In Review"))).toBeVisible();
    await expect(canvas.getByText(l10n.toolCards.readyHowToTest)).toBeVisible();
  },
};

/** Needs the operator to test it; the ticket was already there. */
export const NeedsYou: Story = {
  args: { card: { kind: "readyForReview", review: { needsYou: true, summary: SUMMARY, howToTest: HOW, status: "ok", ticket: "ENG-412", ticketStatus: "In Review" } } },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByText(l10n.toolCards.readyNeedsYou)).toBeVisible();
    await expect(canvas.getByText(l10n.toolCards.readyStays("ENG-412", "In Review"))).toBeVisible();
  },
};

/** The ready rule is off. */
export const RuleOff: Story = { args: { card: { kind: "readyForReview", review: { summary: SUMMARY, status: "ruleOff" } } } };

/** The ticket has no ready status. */
export const NoStatus: Story = { args: { card: { kind: "readyForReview", review: { summary: SUMMARY, status: "noSuchStatus" } } } };

/** The tracker is not connected. */
export const NotConnected: Story = { args: { card: { kind: "readyForReview", review: { status: "notConnected" } } } };

/** The tracker could not be reached. */
export const Failed: Story = {
  args: { card: { kind: "readyForReview", review: { summary: SUMMARY, status: "timeout" } } },
  play: async ({ canvasElement }) => {
    await expect(within(canvasElement).getByText(l10n.toolCards.readyFailed)).toBeVisible();
  },
};
