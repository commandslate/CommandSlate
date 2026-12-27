import type { Meta, StoryObj } from "@storybook/react-vite";

import type { AcpAgentsReply } from "../../../engine/wire.ts";
import { clickFirst } from "../../../../.storybook/fixtures/play.ts";
import { mocked, SAMPLE_MACHINE } from "../../../../.storybook/mocks/index.ts";
import { settingsColumn, statusWith } from "../../../../.storybook/mocks/settingsEngine.tsx";
import { AcpAgentsGroup } from "./AcpAgentsGroup.tsx";

const AGENTS: AcpAgentsReply = {
  type: "acpAgents",
  agents: [
    { id: "acp-gemini-cli", name: "Gemini CLI", command: "gemini --acp", variables: ["GEMINI_API_KEY"], installed: true, models: 6 },
    { id: "acp-goose", name: "Goose", command: "goose acp", variables: [], installed: true, models: 0 },
    { id: "acp-opencode", name: "OpenCode", command: "opencode acp", variables: [], installed: false, models: 12 },
  ],
};

const listing = (reply: AcpAgentsReply) =>
  mocked({
    store: { status: statusWith("acpa1"), machine: SAMPLE_MACHINE, settings: {} },
    bridge: { ask: { acpAgents: () => reply, acpAgentAction: () => reply } },
  });

const meta = {
  title: "Settings/AcpAgentsGroup",
  component: AcpAgentsGroup,
  decorators: [settingsColumn],
  parameters: listing(AGENTS),
} satisfies Meta<typeof AcpAgentsGroup>;

export default meta;
type Story = StoryObj<typeof meta>;

/** One with models to pick, one with no choice, one whose command is gone. */
export const Default: Story = {};

export const None: Story = { parameters: listing({ type: "acpAgents", agents: [] }) };

/** Editing: its variables are named and their values are not. */
export const Editing: Story = { play: clickFirst('[data-action="edit-acp-agent"]') };
