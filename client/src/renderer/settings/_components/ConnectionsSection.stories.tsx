import type { Meta, StoryObj } from "@storybook/react-vite";

import { mocked, SAMPLE_MACHINE } from "../../../../.storybook/mocks/index.ts";
import { appSettingsAsks, SAMPLE_WORKSPACE, SETTINGS_STATUS, settingsColumn, workspaceSettingsAsks } from "../../../../.storybook/mocks/settingsEngine.tsx";
import { ConnectionsSection } from "./ConnectionsSection.tsx";

/**
 * Agent sign-in and MCP, outside agents and plugins as one page; each part has stories of its own. Their reads are left unanswered
 * here, so each part shows as it does while loading.
 */
const meta = {
  title: "Settings/ConnectionsSection",
  component: ConnectionsSection,
  decorators: [settingsColumn],
  parameters: mocked({
    store: { status: SETTINGS_STATUS, machine: SAMPLE_MACHINE, workspaceDir: SAMPLE_WORKSPACE, settings: {} },
    bridge: { ask: { ...appSettingsAsks, ...workspaceSettingsAsks() } },
  }),
} satisfies Meta<typeof ConnectionsSection>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Keep the agent CLIs up to date first, above the agents, then the parts under their headings. */
export const Default: Story = {};

/** The agent CLIs no longer update themselves: the row carries the changed dot and Reset. */
export const CliUpdatesOff: Story = { parameters: mocked({ store: { settings: { agentCliAutoUpdate: false } } }) };
