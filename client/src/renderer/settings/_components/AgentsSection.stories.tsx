import type { Meta, StoryObj } from "@storybook/react-vite";
import { userEvent, within } from "storybook/test";

import { mocked, SAMPLE_MACHINE, SAMPLE_STATUS } from "../../../../.storybook/mocks/index.ts";
import { appSettingsAsks, SAMPLE_WORKSPACE, SETTINGS_STATUS, settingsColumn, workspaceSettingsAsks } from "../../../../.storybook/mocks/settingsEngine.tsx";
import { l10n } from "../../l10n.ts";
import { AgentsSection } from "./AgentsSection.tsx";

const meta = {
  title: "Settings/AgentsSection",
  component: AgentsSection,
  decorators: [settingsColumn],
  parameters: mocked({
    store: { status: SETTINGS_STATUS, machine: SAMPLE_MACHINE, workspaceDir: SAMPLE_WORKSPACE, settings: {} },
    bridge: { ask: { ...appSettingsAsks, ...workspaceSettingsAsks() } },
  }),
} satisfies Meta<typeof AgentsSection>;

export default meta;
type Story = StoryObj<typeof meta>;

/** macOS, a workspace read, every setting at its default; the switches and selects move. */
export const Default: Story = {};

/** Standing instructions written, questions off, and the background rows changed: each changed row has its dot and Reset, and Advanced its dot. */
export const Customised: Story = {
  parameters: mocked({
    store: {
      settings: { sessionDaemon: true, autoSuspendGraceMinutes: 120, hideClaudeAttribution: false, loadClaudeAiConnectors: true },
    },
    bridge: {
      ask: workspaceSettingsAsks({
        custom_system_prompt: "Answer in British English. Run the tests before saying a change is done.",
        allow_operator_questions: false,
      }),
    },
  }),
};

/** Suspend is off, so its delay goes inert. */
export const DependentRowsInert: Story = { parameters: mocked({ store: { settings: { sessionDaemon: false, autoSuspend: false } } }) };

/** An installed app: automations can start at sign-in, here switched on. */
export const StartsAtSignIn: Story = {
  parameters: mocked({ bridge: { methods: { backgroundService: async () => ({ supported: true, on: true }), setBackgroundService: async (on: boolean) => ({ supported: true, on }) } } }),
};

/** The Advanced fold opened on the claude.ai connectors switch. */
export const AdvancedOpen: Story = {
  play: async ({ canvasElement }) => {
    await userEvent.click(within(canvasElement).getByRole("button", { name: l10n.settingsAdvanced }));
  },
};

/** The workspace's settings are still being read: its rows wait, the app's work. */
export const WorkspaceLoading: Story = { parameters: mocked({ bridge: { ask: { workspaceSettings: () => undefined } } }) };

/** No workspace open: the instructions say so and the questions switch is inert. */
export const NoWorkspace: Story = { parameters: mocked({ store: { workspaceDir: null } }) };

/** An engine without workspace settings (wset1). */
export const NoWorkspaceSettingsEngine: Story = { parameters: mocked({ store: { status: { ...SAMPLE_STATUS, capabilities: ["set1"] } } }) };

/** The engine refused to read the workspace's settings. */
export const ReadRefused: Story = {
  parameters: mocked({ bridge: { ask: { workspaceSettings: () => ({ ok: false, reason: "The workspace's settings file could not be read." }) } } }),
};
