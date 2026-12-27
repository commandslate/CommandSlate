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

/** Two projects read together, their turns on two accounts and some on none. */
const SPACES = [
  { name: "storefront", label: "storefront", workspaceDir: "/ws", folders: [] },
  { name: "billing-api", label: "billing-api", workspaceDir: "/ws2", folders: [] },
];
const onAccounts = (threads: InsightsThread[], dir: string) =>
  threads.map((t, i) => ({ ...t, id: `${dir}-${t.id}`, days: t.days.map((d, j) => ((i + j) % 3 === 0 ? d : { ...d, account: (i + j) % 3 === 1 ? "slot-a" : "slot-b" })) }));
const ACCOUNTS = {
  type: "harnessAccounts" as const,
  revision: 1,
  providers: [
    {
      id: "claude",
      displayName: "Claude Code",
      binary: "claude",
      configDirName: ".claude",
      hasProbeableIdentity: true,
      pinnedHere: false,
      probing: false,
      slots: [
        { id: "slot-a", isAmbient: true, state: "signedIn", probed: true, mismatched: false, mergePostponed: false, nickname: "Personal" },
        { id: "slot-b", isAmbient: false, state: "signedIn", probed: true, mismatched: false, mergePostponed: false, nickname: "Work" },
      ],
    },
  ],
};

export const AllProjects: Story = {
  parameters: mocked({
    store: { status: { ...READY, capabilities: ["ins1", "hacct1"] }, workspaceDir: "/ws", workspaces: SPACES as never },
    bridge: { ask: { insights: (request: { workspaceDir: string }) => ({ type: "insights" as const, threads: onAccounts(INSIGHTS, request.workspaceDir) }), harnessAccounts: () => ACCOUNTS as never } },
  }),
};

export const TokensOnly: Story = {
  parameters: mocked({ store: { status: READY, workspaceDir: "/ws" }, bridge: { ask: { insights: answer(INSIGHTS.map((t) => ({ ...t, costUsd: null, costedTurns: 0, days: t.days.map((d) => ({ ...d, costUsd: null, costedTurns: 0 })) }))) } } }),
};

export const Empty: Story = { parameters: mocked({ store: { status: READY, workspaceDir: "/ws" }, bridge: { ask: { insights: answer([]) } } }) };

export const OlderEngine: Story = { parameters: mocked({ store: { status: SAMPLE_STATUS, workspaceDir: "/ws" } }) };
