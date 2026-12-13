import type { Meta, StoryObj } from "@storybook/react-vite";

import { CodeBlock } from "../chat/_components/CodeBlock.tsx";
import { Code, highlighted } from "./Code.tsx";
import { loadHighlighter } from "./highlighter.ts";

// `highlighted` colours only once the highlighter's chunk is in.
await loadHighlighter();

const TYPESCRIPT = `import { readFile } from "node:fs/promises";

/** The sample's settings, read once at start. */
export type Settings = { name: string; retries: number; verbose?: boolean };

const DEFAULTS: Settings = { name: "acme-api", retries: 3 };

export async function loadSettings(path: string): Promise<Settings> {
  try {
    const text = await readFile(path, "utf8");
    return { ...DEFAULTS, ...(JSON.parse(text) as Partial<Settings>) };
  } catch {
    // A missing file starts from the defaults.
    return DEFAULTS;
  }
}
`;

const RUST = `use std::collections::HashMap;

/// Counts each word in a line of text.
pub fn word_counts(text: &str) -> HashMap<&str, usize> {
    let mut counts = HashMap::new();
    for word in text.split_whitespace() {
        *counts.entry(word).or_insert(0) += 1;
    }
    counts
}
`;

const PLAIN = `Sample notes
------------
First line of a plain text file.
Nothing here is coloured: .txt is not a language.
`;

/** A file long enough to scroll, so a picked line is brought to the middle. */
const LONG = Array.from({ length: 160 }, (_, i) => `export const value${i + 1} = ${i + 1}; // line ${i + 1}`).join("\n") + "\n";

/** One line wider than any window, to show the sideways scroll under fixed numbers. */
const WIDE = `const wide = "${"sample ".repeat(60).trim()}";\nconst next = 2;\n`;

const meta = {
  title: "UI/Code",
  component: Code,
  args: { text: TYPESCRIPT, fileName: "src/settings.ts" },
  argTypes: {
    text: { control: "text" },
    fileName: { control: "text" },
    line: { control: { type: "number", min: 1 } },
  },
  decorators: [
    (Story) => (
      <div style={{ maxWidth: 720, maxHeight: 420, overflow: "auto", border: "1px solid var(--cs-border)", borderRadius: 8, background: "var(--cs-surface)" }}>
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof Code>;

export default meta;
type Story = StoryObj<typeof meta>;

export const TypeScript: Story = {};

export const Rust: Story = { args: { text: RUST, fileName: "src/lib.rs" } };

/** Not a known language: shown plain, still numbered. */
export const PlainText: Story = { args: { text: PLAIN, fileName: "NOTES.txt" } };

/** A line asked for is lit and brought to the middle. */
export const LineLit: Story = { args: { text: LONG, fileName: "src/values.ts", line: 80 } };

/** A line past the end lights nothing. */
export const LinePastTheEnd: Story = { args: { line: 400 } };

export const WideLine: Story = { args: { text: WIDE, fileName: "src/wide.ts" } };

export const Empty: Story = { args: { text: "", fileName: "src/empty.ts" } };

/** `highlighted`: a piece coloured alone, with no numbers, in the chat's code block (which carries the token colours). */
export const HighlightedFragment: Story = {
  parameters: { controls: { include: ["text", "fileName"] } },
  args: { text: `const greeting = "hello";\nconsole.log(greeting.toUpperCase());`, fileName: "snippet.js" },
  render: (args) => <CodeBlock language="js">{highlighted(args.fileName, args.text)}</CodeBlock>,
};
