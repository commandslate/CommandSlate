import type { Meta, StoryObj } from "@storybook/react-vite";

import type { CliPathReply, OutsideAgent, OutsideAgentsReply } from "../../../engine/wire.ts";
import { mocked, SAMPLE_MACHINE } from "../../../../.storybook/mocks/index.ts";
import { SETTINGS_STATUS, settingsColumn } from "../../../../.storybook/mocks/settingsEngine.tsx";
import { OutsideAgentsSection } from "./OutsideAgentsSection.tsx";

const ENDPOINT = "http://127.0.0.1:47615/mcp";

const RAILS = { autonomy: "propose", maxRunning: 2, maxPerDay: 5, started: [] } as const;

const AGENTS: OutsideAgent[] = [
  {
    id: "a1",
    name: "Claude Code (laptop)",
    level: "full",
    kind: "oauth",
    createdAt: "2026-11-20T09:00:00Z",
    expiresAt: null,
    lastUsedAt: "2026-11-28T08:40:00Z",
    autonomy: "start",
    maxRunning: 2,
    maxPerDay: 5,
    started: [
      { threadId: "t-1a2b3c4d5e6f7a8b", workspaceDir: "/ws", title: "Add dark mode", at: "2026-11-28T08:41:00Z", running: true, stopped: false },
      { threadId: "t-9f8e7d6c5b4a3f2e", workspaceDir: "/ws", title: "Fix the flaky login test", at: "2026-11-27T15:02:00Z", running: false, stopped: false },
      {
        threadId: "t-5e4d3c2b1a0f9e8d",
        workspaceDir: "/ws",
        title: "Bump the SDK",
        at: "2026-11-27T11:20:00Z",
        running: false,
        stopped: true,
        stoppedAt: "2026-11-27T11:31:00Z",
      },
    ],
  },
  { id: "a2", name: "CI reader", level: "read", kind: "token", createdAt: "2026-11-01T12:00:00Z", expiresAt: "2027-02-01T12:00:00Z", lastUsedAt: null, ...RAILS, started: [] },
  { id: "a3", name: "Codex", level: "ask", kind: "oauth", createdAt: "2026-11-25T16:30:00Z", expiresAt: null, lastUsedAt: "2026-11-27T22:10:00Z", ...RAILS, started: [] },
];

const listed = (agents: OutsideAgent[], endpoint: string | null = ENDPOINT): OutsideAgentsReply => ({ type: "outsideAgents", endpoint, agents });
const cli = (state: CliPathReply["state"], path: string | null = "/usr/local/bin/slatectl"): CliPathReply => ({ type: "cliPath", available: true, state, path });

const meta = {
  title: "Settings/OutsideAgentsSection",
  component: OutsideAgentsSection,
  decorators: [settingsColumn],
  parameters: mocked({
    store: { status: SETTINGS_STATUS, machine: SAMPLE_MACHINE, settings: {} },
    bridge: {
      ask: {
        outsideAgents: () => listed(AGENTS),
        cliPath: () => cli("installed"),
        outsideAgentAction: (body: { action?: string }) =>
          body.action === "connect" ? { ...listed(AGENTS), connected: "/Users/sample/.gemini/config/mcp_config.json" } : listed(AGENTS),
        cliPathAction: () => ({ ...cli("installed"), outcome: "installed" }),
      },
    },
  }),
} satisfies Meta<typeof OutsideAgentsSection>;

export default meta;
type Story = StoryObj<typeof meta>;

/** The endpoint up, three approved agents with their levels and last use, and slatectl on the PATH. */
export const Default: Story = {};

/** No agent approved yet, and slatectl not on the PATH. */
export const Empty: Story = {
  parameters: mocked({ bridge: { ask: { outsideAgents: () => listed([]), cliPath: () => cli("notInstalled", null) } } }),
};

/** The endpoint is not served while no workspace window hosts it. */
export const NoEndpoint: Story = {
  parameters: mocked({ bridge: { ask: { outsideAgents: () => listed(AGENTS, null) } } }),
};

/** Another build's slatectl is on the PATH. */
export const OtherBuildOnPath: Story = { parameters: mocked({ bridge: { ask: { cliPath: () => cli("otherBuild") } } }) };

/** Something that is not slatectl holds its name on the PATH. */
export const ForeignOnPath: Story = { parameters: mocked({ bridge: { ask: { cliPath: () => cli("foreign") } } }) };

/** The engine refused to read the agents file. */
export const ReadRefused: Story = {
  parameters: mocked({ bridge: { ask: { outsideAgents: () => ({ ok: false, reason: "The outside agents file could not be read." }) } } }),
};
