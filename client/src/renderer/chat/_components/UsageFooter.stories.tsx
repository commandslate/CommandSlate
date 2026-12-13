import type { Meta, StoryObj } from "@storybook/react-vite";

import { turnEnd } from "../../../../.storybook/fixtures/chat.ts";
import { UsageFooter } from "./UsageFooter.tsx";

/** A Claude Code turn: tokens by kind, its cost, and how full the context is. */
const CLAUDE = { input_tokens: 1_240, cache_read_input_tokens: 61_800, cache_creation_input_tokens: 4_100, output_tokens: 2_950, total_cost_usd: 0.4213, context_tokens: 84_000, context_window: 200_000 };

const meta = {
  title: "Chat/UsageFooter",
  component: UsageFooter,
  decorators: [(Story) => <div style={{ maxWidth: 760 }}>{Story()}</div>],
  args: { turns: [turnEnd(CLAUDE)], turnCount: 7 },
  argTypes: { turnCount: { control: { type: "number", min: 0 } }, turns: { control: "object" } },
} satisfies Meta<typeof UsageFooter>;

export default meta;
type Story = StoryObj<typeof meta>;

/** The turn, what the last one cost and the context gauge; hover for every figure. */
export const Default: Story = {};

/** Context over 80% turns the gauge to a warning. */
export const ContextNearlyFull: Story = { args: { turns: [turnEnd({ ...CLAUDE, context_tokens: 176_000 })] } };

/** A cost the CLI could only partly count. */
export const PartialCost: Story = { args: { turns: [turnEnd({ ...CLAUDE, cost_is_partial: true })] } };

/** Under a cent reads as less than one, never as nothing. */
export const UnderACent: Story = { args: { turns: [turnEnd({ input_tokens: 80, output_tokens: 12, total_cost_usd: 0.0021 })], turnCount: 1 } };

/** No cost reported (Codex, Grok): the last turn's tokens instead, in camelCase as Grok spells them. */
export const TokensOnly: Story = { args: { turns: [turnEnd({ inputTokens: 18_400, outputTokens: 1_210, totalTokens: 19_610, contextTokens: 52_000, contextWindow: 272_000 })] } };

/** Google Antigravity's ACP turn: thought and cache-write tokens in the ACP spec's names. */
export const AcpThoughtTokens: Story = {
  args: { turns: [turnEnd({ inputTokens: 21_000, outputTokens: 900, thoughtTokens: 2_400, cachedReadTokens: 14_000, cachedWriteTokens: 600, totalTokens: 38_900 })] },
};

/** A usage map the CLI marked as incomplete; its tooltip says so. */
export const Incomplete: Story = { args: { turns: [turnEnd({ ...CLAUDE, usage_is_incomplete: true })] } };

/** Turns, but none reported usage: the turn number alone. */
export const TurnCountOnly: Story = { args: { turns: [], turnCount: 3 } };

/** Before the first turn: nothing. */
export const BeforeTheFirstTurn: Story = { args: { turns: [], turnCount: 0 } };
