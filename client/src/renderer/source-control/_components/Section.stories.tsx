import type { Meta, StoryObj } from "@storybook/react-vite";
import { Minus, Plus } from "lucide-react";
import { userEvent } from "storybook/test";

import { deckStrip } from "../../../../.storybook/samples/deck.tsx";
import { l10n } from "../../l10n.ts";
import { IconButton } from "../../ui/IconButton.tsx";
import { Note } from "../../ui/Text.tsx";
import { Section } from "./Section.tsx";

const Rows = (props: { names: string[] }) => (
  <>
    {props.names.map((name) => (
      <div key={name} style={{ padding: "4px var(--cs-space-lg)", fontSize: "var(--cs-text-small)", color: "var(--cs-text-primary)" }}>
        {name}
      </div>
    ))}
  </>
);

const meta = {
  title: "Source Control/Section",
  component: Section,
  decorators: [deckStrip(420)],
  args: { label: l10n.changes, count: 3, children: <Rows names={["src/server.ts", "README.md", "docs/rate-limits.md"]} /> },
  argTypes: {
    label: { control: "text" },
    count: { control: "text" },
    actions: { control: false },
    children: { control: false },
  },
  parameters: { layout: "centered" },
} satisfies Meta<typeof Section>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Open on its rows. */
export const Default: Story = {};

/** With the section's own action at the far right. */
export const WithActions: Story = {
  args: {
    actions: (
      <IconButton title={l10n.scStageAll}>
        <Plus size={14} />
      </IconButton>
    ),
  },
};

/** Staged, with Unstage all. */
export const Staged: Story = {
  args: {
    label: l10n.scStaged,
    count: 2,
    children: <Rows names={["src/limits/bucket.ts", "src/limits/config.ts"]} />,
    actions: (
      <IconButton title={l10n.scUnstageAll}>
        <Minus size={14} />
      </IconButton>
    ),
  },
};

/** Nothing in it. */
export const Empty: Story = { args: { count: 0, children: <Note>{l10n.noChanges}</Note> } };

/** A count in words, as the graph's is. */
export const WordedCount: Story = { args: { label: l10n.graph, count: l10n.scGraphCount(60, true) } };

/** Folded shut. */
export const Folded: Story = {
  play: async ({ canvasElement }) => {
    const fold = canvasElement.querySelector<HTMLElement>("button[aria-expanded]");
    if (fold) await userEvent.click(fold);
  },
};
