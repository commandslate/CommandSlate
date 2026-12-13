import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, within } from "storybook/test";

import { l10n } from "../../l10n.ts";
import { ThreadContextCard } from "./ThreadContextCard.tsx";

const BRIEF = [
  "## Fix the 429s for signed-in users",
  "",
  "Signed-in requests are counted against the **anonymous** bucket. Key the limiter on the account, keep visitors at 60 a minute.",
  "",
  "- Touch only `src/api/limits.ts` and its tests",
  "- Run `npm test` before you call it done",
].join("\n");

/**
 * The thread's standing brief, the transcript's first item: open while the
 * conversation is empty, folded to its first line once it is not; the
 * ticket in its header.
 */
const meta = {
  title: "Chat/ThreadContextCard",
  component: ThreadContextCard,
  decorators: [(Story) => <div style={{ maxWidth: 760 }}>{Story()}</div>],
  args: {
    context: { context: BRIEF, summary: "Fix the 429s for signed-in users", ticket: "ENG-412", ticketUrl: "https://linear.app/acme/issue/ENG-412" },
    conversationIsEmpty: true,
  },
} satisfies Meta<typeof ThreadContextCard>;

export default meta;
type Story = StoryObj<typeof meta>;

/** A new thread: the brief open. */
export const Open: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByText(l10n.toolCards.contextTitle)).toBeVisible();
    await expect(canvas.getByText("Fix the 429s for signed-in users", { selector: "h2" })).toBeVisible();
  },
};

/** The conversation has begun: folded to its first line, and a click opens it. */
export const Folded: Story = {
  args: { conversationIsEmpty: false },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.queryByRole("heading")).toBeNull();
    // The header's lead and its chevron both open it; the chevron here.
    await userEvent.click(canvas.getAllByRole("button", { name: l10n.toolCards.contextExpand, expanded: false }).at(-1)!);
    await expect(canvas.getByRole("heading")).toBeVisible();
  },
};

/** Files attached to the brief. */
export const WithAttachments: Story = {
  args: { context: { context: "Match the mock-up.", summary: "Match the mock-up.", attachments: ["/Users/sample/.commandslate/dropped/mockup.png", "/Users/sample/.commandslate/dropped/spec.pdf"] } },
};

/** A ticket and no prose: the header only. */
export const TicketOnly: Story = {
  args: { context: { context: "", ticket: "ENG-77" } },
  play: async ({ canvasElement }) => {
    await expect(within(canvasElement).getByText(l10n.toolCards.contextTicket)).toBeVisible();
  },
};
