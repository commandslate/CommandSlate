import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, waitFor, within } from "storybook/test";

import { mocked, SAMPLE_MACHINE, type BridgeMock } from "../../../../.storybook/mocks/index.ts";
import { SAMPLE_WORKSPACE, SETTINGS_STATUS, settingsColumn, workspaceSettingsAsks } from "../../../../.storybook/mocks/settingsEngine.tsx";
import { l10n } from "../../l10n.ts";
import { PermissionsSection } from "./PermissionsSection.tsx";

type Trust = { path: string; trusted: boolean; source: string };

const TRUST: Trust[] = [
  { path: "/Users/sample/Workspaces/acme/acme-api", trusted: true, source: "commandslate" },
  { path: "/Users/sample/Workspaces/acme/acme-web", trusted: true, source: "claude" },
  { path: "/Users/sample/Downloads/unpacked-tool", trusted: false, source: "commandslate" },
  { path: "/Users/sample/Workspaces/scratch", trusted: false, source: "claude" },
];

const TOOLS = ["Bash(npm test:*)", "Bash(git status)", "mcp__commandslate-mcp__browse", "WebFetch(domain:docs.example.com)"];

/** Tool approvals and folder trust that change as they are clicked; every mount starts from [tools] and [entries]. */
function permissionAsks(tools: string[], entries: Trust[], failures: string[] = []): NonNullable<BridgeMock["ask"]> {
  let keptTools = tools;
  let keptTrust = entries;
  return {
    toolApprovals: () => {
      keptTools = [...tools];
      return { type: "toolApprovals", tools: keptTools };
    },
    revokeToolApproval: (body) => {
      keptTools = keptTools.filter((tool) => tool !== body.tool);
      return { type: "toolApprovals", tools: keptTools };
    },
    folderTrust: () => {
      keptTrust = [...entries];
      return { type: "folderTrust", entries: keptTrust, failures: [] };
    },
    setFolderTrust: (body) => {
      keptTrust = keptTrust.map((entry) => (entry.path === body.path ? { ...entry, trusted: body.trusted, source: "commandslate" } : entry));
      return { type: "folderTrust", entries: keptTrust, failures };
    },
    forgetFolderTrust: (body) => {
      keptTrust = keptTrust.filter((entry) => entry.path !== body.path);
      return { type: "folderTrust", entries: keptTrust, failures };
    },
  };
}

const meta = {
  title: "Settings/PermissionsSection",
  component: PermissionsSection,
  decorators: [settingsColumn],
  parameters: mocked({
    store: { status: SETTINGS_STATUS, machine: SAMPLE_MACHINE, workspaceDir: SAMPLE_WORKSPACE },
    bridge: { ask: { ...workspaceSettingsAsks(), ...permissionAsks(TOOLS, TRUST) } },
  }),
} satisfies Meta<typeof PermissionsSection>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Pausing while away, four tools allowed for good, and trust answers from both apps; × and Trust work. */
export const Default: Story = {};

/** Approving while away, already chosen. */
export const ApprovingWhileAway: Story = { parameters: mocked({ bridge: { ask: workspaceSettingsAsks({ unattended_tool_policy: "allow" }) } }) };

/** Choosing to approve while away asks first. */
export const ConfirmApproveWhileAway: Story = {
  parameters: { layout: "fullscreen" },
  play: async ({ canvasElement }) => {
    const select = within(canvasElement).getByRole("button", { name: l10n.prefs.unapprovedTools });
    // Inert until the workspace's settings are read.
    await waitFor(() => expect(select).toBeEnabled());
    await userEvent.click(select);
    await userEvent.click(await within(document.body).findByText(l10n.prefs.unattendedApprove));
  },
};

/** No tools allowed and no trust answers yet. */
export const Empty: Story = { parameters: mocked({ bridge: { ask: permissionAsks([], []) } }) };

/** A trust change saved, but Claude Code's own file could not be written. */
export const TrustSavedButCliFailed: Story = {
  parameters: mocked({ bridge: { ask: permissionAsks(TOOLS, TRUST, ["~/.claude.json is locked."]) } }),
  play: async ({ canvasElement }) => {
    await userEvent.click((await within(canvasElement).findAllByRole("button", { name: l10n.prefs.trustDontTrust }))[0]!);
  },
};

/** A folder forgotten, but Claude Code's own file could not be written: the row goes and the reason shows. */
export const TrustForgottenButCliFailed: Story = {
  parameters: mocked({ bridge: { ask: permissionAsks(TOOLS, TRUST, ["~/.claude.json is locked."]) } }),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click((await canvas.findAllByRole("button", { name: l10n.prefs.trustForget }))[0]!);
    await expect(await canvas.findByText(l10n.prefs.trustForgottenButCliFailed("~/.claude.json is locked."))).toBeVisible();
  },
};

/** Both lists still being read: each block waits empty under its heading. */
export const ListsLoading: Story = { parameters: mocked({ bridge: { ask: { toolApprovals: () => undefined, folderTrust: () => undefined } } }) };

/** The lists could not be read. */
export const ReadRefused: Story = {
  parameters: mocked({
    bridge: {
      ask: {
        toolApprovals: () => ({ ok: false, reason: "The workspace's approvals could not be read." }),
        folderTrust: () => ({ ok: false, reason: "The trust store could not be read." }),
      },
    },
  }),
};

/** The workspace's settings are still being read. */
export const WorkspaceLoading: Story = { parameters: mocked({ bridge: { ask: { workspaceSettings: () => undefined } } }) };

/** No workspace open: no tool list, and the policy is inert. */
export const NoWorkspace: Story = { parameters: mocked({ store: { workspaceDir: null } }) };
