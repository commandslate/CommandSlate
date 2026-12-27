import type { Meta, StoryObj } from "@storybook/react-vite";

import type { Quote } from "../_lib/quotes.ts";
import { QuoteCards } from "./QuoteCards.tsx";

const REPLY: Quote = { source: { kind: "reply" }, text: "We could cache the token in memory.\n\nIt is read on every request, so the saving is real.", comment: "On disk, not in memory: the workers do not share it." };
const FILE: Quote = {
  source: { kind: "file", path: "src/auth/session.ts", repo: "acme-web", from: 12, to: 16 },
  text: "export async function refresh(session: Session): Promise<Session> {\n  const token = await readToken(session.id);\n  // TODO: what if there is none?\n  return { ...session, token, refreshedAt: Date.now() };\n}",
  comment: "Throw `SessionExpired` here.",
};
const DIFF: Quote = {
  source: { kind: "diff", path: "src/auth/token.ts", repo: "acme-web", from: 3, to: 5 },
  text: " export async function readToken(id: string, options: Options = {}) {\n-  return cache.get(id);\n+  return options.fresh ? fetchToken(id) : cache.get(id);\n }",
  comment: "",
};
const LONG: Quote = {
  source: { kind: "file", path: "logs/session.log", from: 1, to: 40 },
  text: Array.from({ length: 40 }, (_, i) => `2026-11-27T14:${String(i).padStart(2, "0")}:00Z  INFO  session ${1000 + i} refreshed in ${20 + i}ms from the edge cache in eu-west`).join("\n"),
  comment: "Which of these were slow?",
};

const meta = {
  title: "Chat/QuoteCards",
  component: QuoteCards,
  decorators: [(Story) => <div style={{ maxWidth: 560, marginLeft: "auto" }}>{Story()}</div>],
  args: { quotes: [REPLY, FILE, DIFF] },
} satisfies Meta<typeof QuoteCards>;

export default meta;
type Story = StoryObj<typeof meta>;

/** A sent message's quotes: a reply's words, a file's lines coloured, a diff's lines washed, and the comment on each. */
export const Default: Story = {};

/** Something pointed at on a page in the Browser: its address, and what the agent was told of it. */
export const FromPage: Story = {
  args: {
    quotes: [
      {
        source: { kind: "page", url: "http://localhost:5173/settings?tab=billing" },
        text: 'button "Save changes"\nSelector: #save\nBox: 120x32 at 640,480 in a 1280x800 viewport\nHTML:\n<button id="save" class="primary">Save changes</button>',
        comment: "Make this the full width on a phone.",
      },
    ],
  },
};

/** One quote with nothing said about it. */
export const NoComment: Story = { args: { quotes: [{ ...REPLY, comment: "" }] } };

/** A long passage scrolls inside its card, sideways too. */
export const LongPassage: Story = { args: { quotes: [LONG] } };

/** A diff's removed lines alone say so, as their numbers are the file's before the change. */
export const RemovedLines: Story = {
  args: { quotes: [{ source: { kind: "diff", path: "src/auth/token.ts", from: 8, to: 9, old: true }, text: "-const TTL = 60;\n-const GRACE = 5;", comment: "Why were these dropped?" }] },
};

/** No quotes: nothing is drawn. */
export const Empty: Story = { args: { quotes: [] } };
