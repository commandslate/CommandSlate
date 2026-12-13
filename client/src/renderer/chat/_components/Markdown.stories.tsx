import type { Meta, StoryObj } from "@storybook/react-vite";

import { locate } from "../../../../.storybook/fixtures/chat.ts";
import { CHECKOUTS, THREAD, WORKSPACE } from "../../../../.storybook/fixtures/turns.ts";
import { mocked } from "../../../../.storybook/mocks/index.ts";
import { FileLinks } from "../_lib/fileLinks.ts";
import { Markdown } from "./Markdown.tsx";

const EVERYTHING = [
  "## What changed",
  "",
  "The session refresh now asks for a **fresh** token, and an expired one is an _error_ of its own. Old behaviour is ~~kept~~ gone.",
  "",
  "1. `refresh` in `src/session.ts:14` reads the token again.",
  "2. `SessionExpired` lives in [errors.ts](src/errors.ts).",
  "3. The login page says why you are there.",
  "",
  "- [x] Refresh before expiry",
  "- [ ] A test for the redirect",
  "",
  "> The staging database was reset this morning.",
  "",
  "```ts",
  "export async function refresh(session: Session): Promise<Session> {",
  "  const token = await readToken(session.id, { fresh: true });",
  "  if (!token) throw new SessionExpired(session.id);",
  "  return { ...session, token, refreshedAt: Date.now() };",
  "}",
  "```",
  "",
  "| File | Added | Removed |",
  "| --- | ---: | ---: |",
  "| src/session.ts | 2 | 1 |",
  "| src/errors.ts | 6 | 0 |",
  "",
  "See the [OAuth notes](https://example.com/docs/tokens) for why.",
  "",
  "---",
  "",
  "Run `npm test` to check.",
].join("\n");

const meta = {
  title: "Chat/Markdown",
  component: Markdown,
  decorators: [(Story) => <div style={{ maxWidth: 760 }}>{Story()}</div>],
  args: { text: EVERYTHING },
  argTypes: { text: { control: "text" } },
} satisfies Meta<typeof Markdown>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Headings, lists, tasks, a quote, highlighted code, a table, links and a rule. Outside a thread, paths stay plain. */
export const Default: Story = {};

export const Paragraph: Story = { args: { text: "Done. Both tests pass, and the login page now says why you were sent back to it." } };

/** Several fenced blocks: a language each, one with none. */
export const CodeBlocks: Story = {
  args: {
    text: [
      "```bash",
      "npm test -- session",
      "```",
      "",
      "```json",
      '{ "sessionTtlMs": 3600000, "refreshEarlyMs": 60000 }',
      "```",
      "",
      "```",
      "PASS test/session.test.ts",
      "```",
    ].join("\n"),
  },
};

/** In the thread's own chat: paths its checkouts hold become links with their file's mark; one they do not hold stays code. */
export const WithFileLinks: Story = {
  args: {
    text: [
      "I changed `src/session.ts` and `app/login/page.tsx`, and read `src/token.ts:3`.",
      "",
      "The [whole src folder](src/) is covered, see [the readme](README.md).",
      "",
      "`docs/missing.md` is not in either checkout, and [this link](notes/gone.md:4) says so when clicked.",
    ].join("\n"),
  },
  decorators: [(Story) => <FileLinks.Provider value={THREAD}>{Story()}</FileLinks.Provider>],
  parameters: mocked({ store: { workspaceDir: WORKSPACE, threadId: THREAD, checkouts: CHECKOUTS }, bridge: { ask: { threadWork: locate } } }),
};

/** A table wider than the column scrolls inside itself. */
export const WideTable: Story = {
  args: {
    text: [
      "| Origin | Allowed | Since | Owner | Rebuilt | Notes |",
      "| --- | --- | --- | --- | --- | --- |",
      "| https://app.example.com | yes | 2024 | web | on release | production, behind the CDN |",
      "| https://staging.example.com | yes | 2025 | web | nightly | rebuilt from main every night at 02:00 |",
      "| https://preview.example.com | new | today | web | every merge request | one deployment per open merge request |",
    ].join("\n"),
  },
};

/** TeX math in each form an agent writes it, typeset; a formula KaTeX cannot read shows its source in red, and prices stay prose. */
export const TeXMath: Story = {
  args: {
    text: [
      "The circle's area is $\\pi r^2$, and its circumference \\(2\\pi r\\).",
      "$$\n\\int_0^1 x^2\\,dx = \\frac{1}{3}\n$$",
      "\\[\n\\sum_{n=1}^{\\infty} \\frac{1}{n^2} = \\frac{\\pi^2}{6}\n\\]",
      "Inline display: \\[e^{i\\pi} + 1 = 0\\] in a sentence.",
      "A typo: $\\fracc{1}{2}$. The plan costs $5 a month, or $50 a year.",
    ].join("\n\n"),
  },
};

/** The light theme and the dark Default together. */
export const BothThemes: Story = { parameters: { layout: "fullscreen" }, globals: { theme: "side-by-side" } };
