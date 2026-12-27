import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import { expect, fn, userEvent } from "storybook/test";

import { SourceEditor } from "./SourceEditor.tsx";

const CODE = `// Waits before the next try.\nexport function backoff(tries: number): number {\n  const base = 250;\n  return Math.min(base * 2 ** tries, 30_000);\n}\n`;

const meta: Meta<typeof SourceEditor> = {
  title: "Explorer/SourceEditor",
  component: SourceEditor,
  args: { text: CODE, fileName: "backoff.ts", onChange: fn(), onSave: fn() },
  render: (args) => {
    const [text, setText] = useState(args.text);
    return <SourceEditor {...args} text={text} onChange={(next) => (setText(next), args.onChange(next))} />;
  },
};
export default meta;
type Story = StoryObj<typeof SourceEditor>;

/** The box over its coloured twin; typing reaches it. */
export const Code: Story = {
  play: async ({ canvasElement, args }) => {
    await userEvent.type(canvasElement.querySelector<HTMLTextAreaElement>("[data-field=file-source]")!, "// more");
    await expect(args.onChange).toHaveBeenCalled();
  },
};

/** Prose wraps, with no line numbers. */
export const Wrapped: Story = { args: { fileName: "README.md", wrap: true, text: `# Notes\n\n${"A long line of prose that wraps at the view's width. ".repeat(6)}\n` } };
