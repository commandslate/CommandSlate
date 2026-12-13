import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, waitFor, within } from "storybook/test";

import { EDIT_DIFF, message } from "../../../../.storybook/fixtures/chat.ts";
import { fileOf, MODIFIED } from "../../../../.storybook/fixtures/turns.ts";
import { l10n } from "../../l10n.ts";
import { DiffLines } from "../../turn-diffs/_components/DiffLines.tsx";
import { Code } from "../../ui/Code.tsx";
import { DiffBlock } from "../../ui/DiffBlock.tsx";
import { loadHighlighter } from "../../ui/highlighter.ts";
import { keepQuotes, quotesFor, useQuotes } from "../_lib/drafts.ts";
import { MAX_QUOTES } from "../_lib/quotes.ts";
import { AssistantMessage } from "./AssistantMessage.tsx";
import { CiteToolbar } from "./CiteToolbar.tsx";
import { QuoteChips } from "./QuoteChips.tsx";

const CHAT = "story-cite";

const REPLY = "The session now refreshes its token before it runs out.\n\nAn expired one sends people back to the login page, with a note that says why.";

const SOURCE = ["export async function refresh(session: Session): Promise<Session> {", "  const token = await readToken(session.id, { fresh: true });", "  if (!token) throw new SessionExpired(session.id);", "  return { ...session, token };", "}", ""].join("\n");

/** What the composer would hold, so a story shows where a cited passage lands. */
function Held() {
  const quotes = useQuotes(CHAT);
  return (
    <QuoteChips
      quotes={quotes}
      onComment={(id, comment) => keepQuotes(CHAT, quotes.map((quote) => (quote.id === id ? { ...quote, comment } : quote)))}
      onRemove={(id) => keepQuotes(CHAT, quotes.filter((quote) => quote.id !== id))}
    />
  );
}

/** Selects the whole of what [selector] matches, the way a drag across it does. */
function select(canvasElement: HTMLElement, selector: string, to = selector): void {
  const range = document.createRange();
  range.setStart(canvasElement.querySelector(selector)!, 0);
  const end = [...canvasElement.querySelectorAll(to)].at(-1)!;
  range.setEnd(end, end.childNodes.length);
  const selection = document.getSelection()!;
  selection.removeAllRanges();
  selection.addRange(range);
}

const citeButton = () => within(document.body).findByRole("button", { name: l10n.cite.action });

const meta = {
  title: "Chat/CiteToolbar",
  component: CiteToolbar,
  args: { chatKey: CHAT },
  argTypes: { chatKey: { control: false } },
  decorators: [
    (Story) => (
      <div style={{ maxWidth: 760, display: "flex", flexDirection: "column", gap: 16, userSelect: "text" }}>
        {Story()}
        <Held />
      </div>
    ),
  ],
  beforeEach: async () => {
    keepQuotes(CHAT, []);
    document.getSelection()?.removeAllRanges();
    // Code is coloured from the start: colouring it later redraws its text, which lets go of a selection in it.
    await loadHighlighter();
  },
} satisfies Meta<typeof CiteToolbar>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Select some of the reply and Cite shows over it; a click puts the passage in the composer and lets the selection go. */
export const OverAReply: Story = {
  render: (args) => (
    <>
      <AssistantMessage message={message("assistant", REPLY)} />
      <CiteToolbar {...args} />
    </>
  ),
  play: async ({ canvasElement }) => {
    select(canvasElement, '[data-cite="reply"] p');
    await userEvent.click(await citeButton());
    await waitFor(() => expect(canvasElement.querySelector('[data-quote="reply"]')).not.toBeNull());
    await expect(within(canvasElement).getByText(l10n.cite.reply)).toBeVisible();
    await expect(document.getSelection()?.isCollapsed).toBe(true);
    await waitFor(() => expect(within(document.body).queryByRole("button", { name: l10n.cite.action })).toBeNull());
  },
};

/** The same reply with the selection left standing, to see the action in place. */
export const Shown: Story = {
  render: OverAReply.render,
  play: async ({ canvasElement }) => {
    select(canvasElement, '[data-cite="reply"] p');
    await expect(await citeButton()).toBeVisible();
  },
};

/** Lines of an edit's diff are quoted whole, with their marks and the file's line numbers. */
export const OverADiff: Story = {
  render: (args) => (
    <>
      <DiffBlock diff={EDIT_DIFF} path="src/auth/session.ts" />
      <CiteToolbar {...args} />
    </>
  ),
  play: async ({ canvasElement }) => {
    // From the removed line to the second added one.
    select(canvasElement, '[data-kind="remove"] [data-cite-text]', '[data-kind="add"] [data-cite-text]');
    await userEvent.click(await citeButton());
    await waitFor(() => expect(within(canvasElement).getByText(l10n.cite.diffOf("session.ts:13-14"))).toBeVisible());
  },
};

/** Turn diffs' lines side by side: a line that did not change is on both sides and is quoted once, and the numbers are the file's after the change. */
export const OverTurnDiffs: Story = {
  render: (args) => (
    <>
      <DiffLines file={fileOf(MODIFIED)} split wrap repo="acme-api" />
      <CiteToolbar {...args} />
    </>
  ),
  play: async ({ canvasElement }) => {
    // From the function's first line, through the line removed, to the second line added.
    select(canvasElement, "[data-new='13'] [data-cite-text]", "[data-new='15'] [data-cite-text]");
    await userEvent.click(await citeButton());
    const chip = await waitFor(() => within(canvasElement).getByText(l10n.cite.diffOf("session.ts:13-15")));
    await expect(chip).toHaveAttribute("title", l10n.cite.diffOf("src/session.ts:13-15"));
    await expect(quotesFor(CHAT)[0]?.text).toBe(
      [" export async function refresh(session: Session): Promise<Session> {", "-  const token = await readToken(session.id);", "+  const token = await readToken(session.id, { fresh: true });", "+  if (!token) throw new SessionExpired(session.id);"].join("\n"),
    );
  },
};

/** A file's text is quoted by its lines. */
export const OverAFile: Story = {
  render: (args) => (
    <>
      <div data-cite="file" data-cite-path="src/auth/session.ts" data-cite-repo="acme-web" style={{ overflow: "auto", border: "1px solid var(--cs-border)", borderRadius: 8 }}>
        <Code text={SOURCE} fileName="session.ts" />
      </div>
      <CiteToolbar {...args} />
    </>
  ),
  play: async ({ canvasElement }) => {
    // Out of the middle of line 2 to the middle of line 3.
    const text = canvasElement.querySelector("[data-cite-lines]")!;
    const walker = document.createTreeWalker(text, NodeFilter.SHOW_TEXT);
    const nodes: Text[] = [];
    while (walker.nextNode()) nodes.push(walker.currentNode as Text);
    const at = (offset: number): [Text, number] => {
      let left = offset;
      for (const node of nodes) {
        if (left <= node.length) return [node, left];
        left -= node.length;
      }
      throw new Error("Past the end of the file");
    };
    const range = document.createRange();
    range.setStart(...at(SOURCE.indexOf("readToken")));
    range.setEnd(...at(SOURCE.indexOf("SessionExpired")));
    document.getSelection()!.removeAllRanges();
    document.getSelection()!.addRange(range);
    await userEvent.click(await citeButton());
    await waitFor(() => expect(within(canvasElement).getByText("session.ts:2-3")).toBeVisible());
    await expect(canvasElement.querySelector('[data-quote="file"] [title]')).toHaveAttribute("title", "src/auth/session.ts:2-3");
  },
};

/** With the composer full the action says so and cannot be pressed. */
export const Full: Story = {
  render: OverAReply.render,
  play: async ({ canvasElement }) => {
    keepQuotes(CHAT, Array.from({ length: MAX_QUOTES }, (_, i) => ({ source: { kind: "reply" as const }, text: `Passage ${i + 1}`, comment: "" })));
    select(canvasElement, '[data-cite="reply"] p');
    const cite = await citeButton();
    await expect(cite).toBeDisabled();
    await expect(cite).toHaveAttribute("title", l10n.cite.full(MAX_QUOTES));
  },
};
