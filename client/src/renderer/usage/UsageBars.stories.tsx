import type { Meta, StoryObj } from "@storybook/react-vite";

import { INSIGHTS } from "../../../.storybook/fixtures/insights.ts";
import { clickFirst, clickInPage } from "../../../.storybook/fixtures/play.ts";
import { ALL, ANTIGRAVITY_UNKNOWN, CLAUDE, CLAUDE_UNKNOWN, CODEX, GROK, GROK_STALE } from "../../../.storybook/fixtures/usage.ts";
import { mocked, SAMPLE_STATUS, type AskHandler } from "../../../.storybook/mocks/index.ts";
import type { HarnessUsage } from "./usage.ts";
import { UsageBars } from "./UsageBars.tsx";

const answer =
  (harnesses: HarnessUsage[]): AskHandler<"harnessUsage"> =>
  () => ({ type: "harnessUsage", harnesses });

/** An engine that reads usage (usage1). */
const READY = { ...SAMPLE_STATUS, capabilities: ["usage1"] };

const meta = {
  title: "Usage/UsageBars",
  component: UsageBars,
  // A strip of the bottom bar, low in the frame so the panel opens upward as it does there.
  decorators: [
    (Story) => (
      <div style={{ paddingTop: 420 }}>
        <div style={{ display: "flex", justifyContent: "flex-end", gap: 4, height: 24, alignItems: "center", padding: "0 8px", borderTop: "1px solid var(--cs-border)", background: "var(--cs-frame)" }}>{Story()}</div>
      </div>
    ),
  ],
  parameters: mocked({ store: { status: READY }, bridge: { ask: { harnessUsage: answer(ALL) } } }),
} satisfies Meta<typeof UsageBars>;

export default meta;
type Story = StoryObj<typeof meta>;

/** One bar per signed-in harness: calm, near and full. */
export const Default: Story = {};

/** A click opens the detail on that harness, read again as it opens. */
export const Open: Story = { play: clickFirst("[data-usage]") };

/** On an engine that reads Insights, the detail has two tabs: the accounts' limits, and this space's own count. */
export const OpenWithInsights: Story = {
  parameters: mocked({
    store: { status: { ...READY, capabilities: ["usage1", "ins1"] }, workspaceDir: "/ws" },
    bridge: { ask: { harnessUsage: answer(ALL), insights: () => ({ type: "insights", threads: INSIGHTS }) } },
  }),
  play: clickFirst("[data-usage]"),
};

/** "This workspace": today, the week and the month, the models, what stands out, and the way into Insights. */
export const ThisWorkspace: Story = {
  ...OpenWithInsights,
  play: async (context) => {
    await clickFirst("[data-usage]")(context);
    await clickInPage('[data-scope="workspace"]')(context);
  },
};

/** A harness with no figure shows a dash, never a zero. */
export const NoFigures: Story = { parameters: mocked({ bridge: { ask: { harnessUsage: answer([CLAUDE_UNKNOWN, CODEX, GROK_STALE, ANTIGRAVITY_UNKNOWN]) } } }) };

export const OneHarness: Story = { parameters: mocked({ bridge: { ask: { harnessUsage: answer([CLAUDE]) } } }) };

/** Past the limit: the figure says so. */
export const OverTheLimit: Story = { parameters: mocked({ bridge: { ask: { harnessUsage: answer([{ ...GROK, percent: 112 }]) } } }) };

/** An engine without usage1, or not ready: no usage at all. */
export const EngineWithoutUsage: Story = { parameters: mocked({ store: { status: SAMPLE_STATUS } }) };
