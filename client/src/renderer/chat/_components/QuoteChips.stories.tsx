import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import { expect, fn, userEvent, within } from "storybook/test";

import { l10n } from "../../l10n.ts";
import type { DraftQuote } from "../_lib/drafts.ts";
import { QuoteChips } from "./QuoteChips.tsx";

const REPLY: DraftQuote = { id: "q-1", source: { kind: "reply" }, text: "We could cache the token in memory.\nIt is read on every request.", comment: "" };
const FILE: DraftQuote = {
  id: "q-2",
  source: { kind: "file", path: "src/auth/session.ts", repo: "acme-web", from: 12, to: 14 },
  text: "export async function refresh(session: Session): Promise<Session> {\n  const token = await readToken(session.id);\n  return { ...session, token };",
  comment: "Throw when there is no token.",
};
const DIFF: DraftQuote = {
  id: "q-3",
  source: { kind: "diff", path: "src/auth/token.ts", repo: "acme-web", from: 3, to: 4 },
  text: "-  const token = await readToken(session.id);\n+  const token = await readToken(session.id, { fresh: true });",
  comment: "",
};

const meta = {
  title: "Chat/QuoteChips",
  component: QuoteChips,
  decorators: [(Story) => <div style={{ maxWidth: 760 }}>{Story()}</div>],
  args: { quotes: [REPLY, FILE, DIFF], onComment: fn(), onRemove: fn(), onDone: fn() },
  argTypes: { onComment: { control: false }, onRemove: { control: false }, onDone: { control: false } },
} satisfies Meta<typeof QuoteChips>;

export default meta;
type Story = StoryObj<typeof meta>;

/** A quote from a reply, from a file's lines and from a diff, each with its own comment field. */
export const Default: Story = {};

/** One quote, as it lands from Cite. */
export const One: Story = { args: { quotes: [REPLY] } };

/** Something pointed at on a page in the Browser: its address, then what it is. */
export const FromPage: Story = {
  args: {
    quotes: [{ id: "q-5", source: { kind: "page", url: "http://localhost:5173/settings?tab=billing" }, text: 'button "Save changes"\nSelector: #save\nHTML:\n<button id="save">Save changes</button>', comment: "" }],
  },
};

/** A long path and a long first line are cut; the whole of each is its tooltip. */
export const LongNames: Story = {
  args: {
    quotes: [
      {
        id: "q-4",
        source: { kind: "diff", path: "src/integrations/identity-provider/refresh-token-rotation-handler.ts", from: 1204, to: 1260, old: true },
        text: "-export async function rotateRefreshTokenForEverySessionOfTheAccountThatSignedInFromThisDevice(account: Account): Promise<void> {",
        comment: "",
      },
    ],
  },
};

/** No quotes: nothing is drawn. */
export const Empty: Story = { args: { quotes: [] } };

/** As the composer holds them: a comment is typed into its quote, and a quote is taken off. */
export const Editing: Story = {
  render: function Held(args) {
    const [quotes, setQuotes] = useState(args.quotes);
    return (
      <QuoteChips
        {...args}
        quotes={quotes}
        onComment={(id, comment) => setQuotes(quotes.map((quote) => (quote.id === id ? { ...quote, comment } : quote)))}
        onRemove={(id) => setQuotes(quotes.filter((quote) => quote.id !== id))}
      />
    );
  },
  play: async ({ canvasElement, args }) => {
    const canvas = within(canvasElement);
    const field = canvas.getByLabelText(l10n.cite.commentOn(l10n.cite.reply));
    await userEvent.type(field, "On disk, not in memory.{Enter}");
    await expect(field).toHaveValue("On disk, not in memory.");
    await expect(args.onDone).toHaveBeenCalled();
    await userEvent.click(canvas.getAllByTitle(l10n.cite.remove)[2]!);
    await expect(canvasElement.querySelectorAll("[data-quote]")).toHaveLength(2);
  },
};
