import type { Meta, StoryObj } from "@storybook/react-vite";

import { ALL, ANTIGRAVITY_UNKNOWN, CLAUDE, CLAUDE_CAVEAT, CLAUDE_UNKNOWN, CODEX, CODEX_UNKNOWN, GROK, GROK_STALE } from "../../../../.storybook/fixtures/usage.ts";
import { UsagePanel } from "./UsagePanel.tsx";

const meta = {
  title: "Usage/UsagePanel",
  component: UsagePanel,
  // The panel hangs off the bottom bar in a menu of its own width.
  decorators: [(Story) => <div style={{ width: 320, border: "1px solid var(--cs-border)", borderRadius: 8, background: "var(--cs-surface-raised)" }}>{Story()}</div>],
  args: { harnesses: ALL, first: "claude" },
  argTypes: { first: { control: "inline-radio", options: ["claude", "codex", "grok", "antigravity"] }, harnesses: { control: "object" } },
} satisfies Meta<typeof UsagePanel>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Claude Code's named windows, each with its reset. Click a tab for another harness. */
export const Claude: Story = {};

/** Codex's windows, known by their length. */
export const Codex: Story = { args: { first: "codex" } };

/** Grok's one figure, and where it was read from. */
export const Grok: Story = { args: { first: "grok" } };

/** Google Antigravity's windows, named for their group of models. */
export const Antigravity: Story = { args: { first: "antigravity" } };

/** A single harness. */
export const OnlyOne: Story = { args: { harnesses: [CODEX], first: "codex" } };

/** The harness's own note on the figure, read hours ago. */
export const WithCaveat: Story = { args: { harnesses: [CLAUDE_CAVEAT, CODEX] } };

/** No figure from any harness: why, for each. */
export const NoFigures: Story = { args: { harnesses: [CLAUDE_UNKNOWN, CODEX_UNKNOWN, GROK_STALE, ANTIGRAVITY_UNKNOWN] } };

/** Some known, some not. */
export const Mixed: Story = { args: { harnesses: [CLAUDE, CODEX_UNKNOWN, GROK], first: "codex" } };

/** Nothing signed in: no panel. */
export const Empty: Story = { args: { harnesses: [] } };
