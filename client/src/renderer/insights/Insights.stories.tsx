import type { Meta, StoryObj } from "@storybook/react-vite";

import { INSIGHTS } from "../../../.storybook/fixtures/insights.ts";
import { mocked, SAMPLE_STATUS } from "../../../.storybook/mocks/index.ts";
import type { InsightsThread } from "./_lib/insights.ts";
import { Insights } from "./Insights.tsx";

/** An engine that reads Insights (ins1). */
const READY = { ...SAMPLE_STATUS, capabilities: ["ins1"] };

const answer = (threads: InsightsThread[]) => () => ({ type: "insights" as const, threads });

const meta = {
  title: "Insights/Insights",
  component: Insights,
  args: { onClose: () => undefined },
  parameters: mocked({ store: { status: READY, workspaceDir: "/ws" }, bridge: { ask: { insights: answer(INSIGHTS) } } }),
} satisfies Meta<typeof Insights>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};

export const TokensOnly: Story = {
  parameters: mocked({ store: { status: READY, workspaceDir: "/ws" }, bridge: { ask: { insights: answer(INSIGHTS.map((t) => ({ ...t, costUsd: null, costedTurns: 0, days: t.days.map((d) => ({ ...d, costUsd: null, costedTurns: 0 })) }))) } } }),
};

export const Empty: Story = { parameters: mocked({ store: { status: READY, workspaceDir: "/ws" }, bridge: { ask: { insights: answer([]) } } }) };

export const OlderEngine: Story = { parameters: mocked({ store: { status: SAMPLE_STATUS, workspaceDir: "/ws" } }) };
