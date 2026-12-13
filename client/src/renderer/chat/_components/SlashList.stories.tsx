import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import { fn } from "storybook/test";

import { catalog } from "../_lib/slash.ts";
import { SlashList, type SlashRow } from "./SlashList.tsx";

/** A Claude chat's commands as the composer lists them, with two the CLI reported. */
const COMMANDS: SlashRow[] = catalog("claude", ["security-review", "pr-comments"], ["slash1", "slash2", "btw1"]).map((c) => ({
  id: c.name,
  name: `/${c.name}`,
  hint: c.hint,
  description: c.description,
  source: c.source,
}));

/** The values `/model ` takes. */
const MODELS: SlashRow[] = [
  { id: "opus", name: "opus", hint: "Opus", description: "Most capable, for complex work" },
  { id: "sonnet", name: "sonnet", hint: "Sonnet", description: "Fast and capable, for everyday work" },
  { id: "haiku", name: "haiku", hint: "Haiku", description: "Fastest, for quick questions" },
];

const meta = {
  title: "Chat/SlashList",
  component: SlashList,
  args: { rows: COMMANDS, highlight: 0, onHighlight: fn(), onPick: fn() },
  argTypes: {
    rows: { control: "object" },
    highlight: { control: { type: "number", min: 0 } },
  },
  // It hangs over the composer's box, so it needs a box under it and room above.
  decorators: [
    (Story) => (
      <div style={{ paddingTop: 280, maxWidth: 640 }}>
        <div style={{ position: "relative", height: 44, border: "1px solid var(--cs-border)", borderRadius: "var(--cs-radius-md)" }}>
          <Story />
        </div>
      </div>
    ),
  ],
  // The pointer moves the highlight, as the box does with the arrows.
  render: function Render(args) {
    const [lit, setLit] = useState(args.highlight);
    return (
      <SlashList
        {...args}
        highlight={lit}
        onHighlight={(i) => {
          setLit(i);
          args.onHighlight(i);
        }}
      />
    );
  },
} satisfies Meta<typeof SlashList>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Every command, as `/` alone lists them. */
export const Commands: Story = {};

/** Narrowed by what is typed: `/re`. */
export const Narrowed: Story = { args: { rows: COMMANDS.filter((r) => r.name.startsWith("/re")) } };

/** Past `/model `: the values its argument takes. */
export const ArgumentValues: Story = { args: { rows: MODELS, highlight: 1 } };

/** Nothing by that name. */
export const NoMatch: Story = { args: { rows: [] } };

/** The highlight further down than the list shows: it scrolls into view. */
export const HighlightBelowFold: Story = { args: { highlight: Math.max(0, COMMANDS.length - 1) } };
