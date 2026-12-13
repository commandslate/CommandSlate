import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, within } from "storybook/test";

import type { ChatMessage, ChatToolCard } from "../../../engine/wire.ts";
import { toolCall } from "../../../../.storybook/samples/subAgents.tsx";
import { l10n } from "../../l10n.ts";
import { ToolCard } from "./ToolCard.tsx";

const carded = (tool: string, detail: string, card?: ChatToolCard, failed = false): ChatMessage => ({
  ...toolCall("t1", tool, detail, { failed, result: failed ? "refused: the ticket is closed" : "done" }),
  card,
});

/**
 * A tool step: the card its result became, or the plain step when it has
 * none (a refused or failed review call stays a plain step).
 */
const meta = {
  title: "Chat/ToolCards/ToolCard",
  component: ToolCard,
  decorators: [(Story) => <div style={{ maxWidth: 760 }}>{Story()}</div>],
  args: { step: carded("mcp__commandslate-mcp__ticket_ready_for_review", "", { kind: "readyForReview", review: { summary: "Done.", status: "ok", ticket: "ENG-412", ticketStatus: "In Review", moved: true } }) },
} satisfies Meta<typeof ToolCard>;

export default meta;
type Story = StoryObj<typeof meta>;

/** A ready-for-review call: its card. */
export const Review: Story = {
  play: async ({ canvasElement }) => {
    await expect(within(canvasElement).getByText(l10n.toolCards.readyForReview)).toBeVisible();
  },
};

/** A refused review call: the plain step. */
export const Refused: Story = {
  args: { step: carded("mcp__commandslate-mcp__ticket_ready_for_review", "", undefined, true) },
  play: async ({ canvasElement }) => {
    await expect(within(canvasElement).queryByText(l10n.toolCards.readyForReview)).toBeNull();
  },
};
