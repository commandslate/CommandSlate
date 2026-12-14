import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, userEvent, waitFor } from "storybook/test";

import { ALL, CLAUDE, CODEX, view } from "../../../.storybook/fixtures/accounts.ts";
import { mocked, type AskHandler } from "../../../.storybook/mocks/index.ts";
import { ACME, CLIENT, PERSONAL, PROVIDERS, SAMPLE_ICON, SIDEBAR_STATUS, sidebarStore } from "../../../.storybook/samples/sidebar.tsx";
import type { Provider } from "../../engine/wire.ts";
import type { AccountsView } from "../accounts/accounts.ts";
import { WorkspaceSettingsDialog } from "./WorkspaceSettingsDialog.tsx";

const field = (selector: string) => document.querySelector<HTMLElement>(selector)!;

/** Renames the workspace and saves; the name field starts on the workspace's own name. */
const renameAndSave = async () => {
  await userEvent.clear(field("[data-field=workspace-name]"));
  await userEvent.type(field("[data-field=workspace-name]"), "Acme platform");
  await userEvent.click(field("[data-action=save-workspace]"));
};

/**
 * A space's name, icon and repos. The name is written on Save, which asks
 * `updateWorkspace` and has no answer here, so it stays busy. Its repos are
 * summed up; Choose repos and Change root folder open the repo picker.
 */
const meta = {
  title: "Workspaces/WorkspaceSettingsDialog",
  component: WorkspaceSettingsDialog,
  parameters: { layout: "fullscreen", ...mocked({ store: sidebarStore() }) },
  args: { workspace: ACME, onClose: fn() },
} satisfies Meta<typeof WorkspaceSettingsDialog>;

export default meta;
type Story = StoryObj<typeof meta>;

/** The space on screen: its root, its three repos, and the ways into the picker. */
export const Default: Story = {};

/** With its own icon, which can be changed or removed. */
export const WithIcon: Story = { args: { workspace: { ...ACME, icon: SAMPLE_ICON } } };

/** Another space, renamed. */
export const NotOnScreen: Story = { args: { workspace: CLIENT } };

/** One repo. */
export const OneFolder: Story = { args: { workspace: PERSONAL } };

/** No root: the picker reads the first folder's parent instead. */
export const NoRoot: Story = { args: { workspace: { ...ACME, root: undefined } } };

/** Choose repos opens the picker over the settings, the root reread for repos added since. */
export const ChoosingRepos: Story = {
  parameters: mocked({
    bridge: {
      ask: {
        rootFolders: () => ({
          type: "rootFolders",
          root: ACME.root!,
          folders: [...ACME.folders, `${ACME.root}/mobile`, `${ACME.root}/infra`].map((path) => ({ path, name: path.split("/").pop()!, git: true, linked: false })),
        }),
      },
    },
  }),
  play: async () => {
    await userEvent.click(field("[data-action=choose-repos]"));
  },
};

/** Saved, the engine not answered yet. */
export const Saving: Story = { play: renameAndSave };

/** The engine refused the save. */
export const SaveRefused: Story = {
  parameters: mocked({ bridge: { ask: { updateWorkspace: () => ({ ok: false, reason: "workspace.json is read-only." }) } } }),
  play: renameAndSave,
};

/** Claude Code alone installed: Codex and Grok are listed by the engine but not on this computer. */
const ONLY_CLAUDE = PROVIDERS.map((p) => (p.id === "claude" ? p : { ...p, installed: false }));

/**
 * The engine reads and keeps space settings (wset1) and accounts (hacct1),
 * with [defaults] stored for Acme, [accounts] as the hub's view and
 * [providers] as the agents it lists.
 */
const withSettings = (defaults: Record<string, unknown>, accounts: AccountsView = ALL, providers: Provider[] = PROVIDERS) =>
  mocked({
    store: sidebarStore({ providers, status: { ...SIDEBAR_STATUS, capabilities: [...SIDEBAR_STATUS.capabilities, "wset1", "hacct1", "run2"] } }),
    bridge: {
      ask: {
        workspaceSettings: () => ({ type: "workspaceSettings", values: defaults, defaults: {} }),
        setWorkspaceSettings: (body) => ({ type: "workspaceSettings", values: { ...defaults, ...body.values }, defaults: {} }),
        harnessAccounts: () => ({ type: "harnessAccounts", ...accounts }),
        harnessAccountAction: () => ({ type: "harnessAccounts", ...accounts }),
      },
    },
  });

/** Nothing set: the picker says Automatic (Claude Code); the space in front shows every agent's accounts. */
export const DefaultAgentAutomatic: Story = { parameters: withSettings({}) };

/** The space starts new work on Codex, its model and reasoning level set; the row's Reset goes back to Automatic. */
export const DefaultAgentSet: Story = { parameters: withSettings({ default_agent: "codex", default_model: "gpt-5.5", default_effort: "high" }) };

/** One agent installed: Claude Code's accounts alone, this space pinned to its Work account. */
export const OneAgentInstalled: Story = { parameters: withSettings({}, view([{ ...CLAUDE, pinnedHere: true }]), ONLY_CLAUDE) };

/** Two agents installed: a block each, Claude Code pinned here to Work and Codex on its system account, the default set to Claude Code. */
export const TwoAgentsInstalled: Story = {
  parameters: withSettings({ default_agent: "claude", default_model: "opus", default_effort: "high" }, view([{ ...CLAUDE, pinnedHere: true }, CODEX])),
};

/** The default set to an agent not installed here: the row says new work starts on the automatic pick. */
export const DefaultAgentNotInstalled: Story = {
  parameters: withSettings({ default_agent: "codex", default_model: "gpt-5.5", default_effort: "high" }, view([{ ...CLAUDE, pinnedHere: true }]), ONLY_CLAUDE),
};

/** The default agent's picker open, every agent a tab. */
export const PickingDefaultAgent: Story = {
  parameters: withSettings({}),
  play: async () => {
    await userEvent.click(await waitFor(() => field('[data-part="space-default-agent"] [data-action="model"]')));
  },
};

/** Another space: its default agent can be set; its accounts are picked once it is in front. */
export const DefaultAgentOtherSpace: Story = { args: { workspace: CLIENT }, parameters: withSettings({}) };

/** The engine renames folders on disk (wsren1), answering a rename with [answer]. */
const withRename = (answer?: AskHandler<"renameWorkspaceFolder">) =>
  mocked({
    store: sidebarStore({ status: { ...SIDEBAR_STATUS, capabilities: [...SIDEBAR_STATUS.capabilities, "wsren1"] } }),
    ...(answer && {
      bridge: { ask: { renameWorkspaceFolder: answer, workspaces: () => ({ type: "workspaces" as const, workspaces: [{ ...ACME, label: "Acme platform" }, PERSONAL, CLIENT] }) } },
    }),
  });

/** Types [name] into Rename folder, opened from the root's row. */
const renameTo = async (name: string) => {
  await userEvent.click(field("[data-action=rename-root]"));
  await userEvent.clear(field("[data-field=folder-name]"));
  await userEvent.type(field("[data-field=folder-name]"), name);
};

/** Rename folder, from the root's row: the folder's own name to start from, Rename waiting for a new one. */
export const RenameFolder: Story = {
  parameters: withRename(),
  play: async () => {
    await userEvent.click(field("[data-action=rename-root]"));
    await expect(field("[data-field=folder-name]")).toHaveValue(ACME.root!.split("/").pop());
    await expect(field("[data-action=rename-folder]")).toBeDisabled();
  },
};

/** A new name typed: where the folder ends up, and the project named the same unless unticked. */
export const RenameFolderTyped: Story = {
  parameters: withRename(),
  play: async () => {
    await renameTo("Acme platform");
    await expect(document.body).toHaveTextContent(/Becomes .*\/Acme platform/);
    await expect(document.body).toHaveTextContent("Name the project Acme platform too");
    await expect(field("[data-action=rename-project-too]")).toHaveAttribute("aria-checked", "true");
    await expect(field("[data-action=rename-folder]")).toBeEnabled();
  },
};

/** Renamed: the settings close, as the space now has a new root. */
export const RenameFolderDone: Story = {
  parameters: withRename(() => ({ type: "workspace", workspace: { ...ACME, root: "/Users/sam/Developer/Acme platform", label: "Acme platform" } })),
  play: async ({ args }) => {
    await renameTo("Acme platform");
    await userEvent.click(field("[data-action=rename-folder]"));
    await waitFor(() => expect(args.onClose).toHaveBeenCalled());
  },
};

/** Renamed, but not everything followed: what still names the old path, until closed. */
export const RenameFolderPartly: Story = {
  parameters: withRename(() => ({
    type: "workspace",
    workspace: { ...ACME, root: "/Users/sam/Developer/Acme platform", label: "Acme platform" },
    notFollowed: ["Thread t-1 still names the old path: the threads file is read-only."],
  })),
  play: async ({ args }) => {
    await renameTo("Acme platform");
    await userEvent.click(field("[data-action=rename-folder]"));
    await waitFor(() => expect(document.body).toHaveTextContent("still point at the old name"));
    await expect(document.body).toHaveTextContent("Thread t-1 still names the old path");
    await expect(args.onClose).not.toHaveBeenCalled();
    await userEvent.click(field("[data-action=rename-folder-close]"));
    await waitFor(() => expect(args.onClose).toHaveBeenCalled());
  },
};

/** The engine refused: a folder of that name is there already. */
export const RenameFolderRefused: Story = {
  parameters: withRename(() => ({ ok: false, reason: "/Users/sam/Developer/acme-web already exists" })),
  play: async () => {
    await renameTo("acme-web");
    await userEvent.click(field("[data-action=rename-folder]"));
    await waitFor(() => expect(document.body).toHaveTextContent("already exists"));
  },
};

/** An engine without the rename, or a mirrored space: no Rename folder. */
export const RenameFolderNotOffered: Story = {
  args: { workspace: { ...ACME, mirroredFrom: "Studio Mac" } },
  parameters: withRename(),
  play: async () => {
    await expect(document.querySelector("[data-action=rename-root]")).toBeNull();
  },
};

/** Remove workspace turns the dialog into its question. */
export const Removing: Story = {
  play: async () => {
    await userEvent.click(field("[data-action=remove-workspace]"));
  },
};
