import type { Meta, StoryObj } from "@storybook/react-vite";

import { highlighted } from "../../ui/Code.tsx";
import { loadHighlighter } from "../../ui/highlighter.ts";
import { CodeBlock } from "./CodeBlock.tsx";

// The args below are coloured as the module loads, so the highlighter's chunk comes first.
await loadHighlighter();

const TS = [
  "export async function refresh(session: Session): Promise<Session> {",
  "  const token = await readToken(session.id, { fresh: true });",
  "  if (!token) throw new SessionExpired(session.id);",
  "  return { ...session, token, refreshedAt: Date.now() };",
  "}",
].join("\n");

/** Code as a reply's fenced block arrives: a `<code>` of highlighted spans. */
const code = (fileName: string, text: string, language?: string) => <code className={language ? `hljs language-${language}` : undefined}>{highlighted(fileName, text)}</code>;

const meta = {
  title: "Chat/CodeBlock",
  component: CodeBlock,
  decorators: [(Story) => <div style={{ maxWidth: 760 }}>{Story()}</div>],
  args: { language: "ts", children: code("example.ts", TS, "ts") },
  argTypes: { language: { control: "text" }, children: { control: false } },
} satisfies Meta<typeof CodeBlock>;

export default meta;
type Story = StoryObj<typeof meta>;

/** A language, the copy button, and the code. */
export const Default: Story = {};

export const Shell: Story = { args: { language: "bash", children: code("run.sh", "npm test -- session && npm run lint", "bash") } };

/** No language named: the head keeps only the copy button. */
export const NoLanguage: Story = { args: { language: undefined, children: code("output.txt", "PASS test/session.test.ts\nTests: 2 passed, 2 total") } };

/** A line longer than the column scrolls inside the block. */
export const LongLine: Story = {
  args: {
    language: "ts",
    children: code(
      "config.ts",
      'export const allowedOrigins = ["https://app.example.com", "https://staging.example.com", "https://preview.example.com", "https://docs.example.com", "https://status.example.com"];',
      "ts",
    ),
  },
};
