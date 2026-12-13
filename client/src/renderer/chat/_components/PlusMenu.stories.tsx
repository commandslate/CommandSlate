import type { Meta, StoryObj } from "@storybook/react-vite";
import { useEffect, useState } from "react";
import { expect, fn, userEvent, waitFor, within } from "storybook/test";

import type { ClaudeAgentsReply, McpServersReply } from "../../../engine/wire.ts";
import { mocked, type BridgeMock } from "../../../../.storybook/mocks/index.ts";
import { hubStore, SAMPLE_FOLDERS } from "../../../../.storybook/samples/hub.tsx";
import { l10n } from "../../l10n.ts";
import type { McpServer } from "../../mcp/_lib/mcp.ts";
import { putPlugins } from "../../plugins/_lib/plugins.ts";
import type { InstalledPlugin } from "../../../shared/plugins.ts";
import { PlusMenu } from "./PlusMenu.tsx";

/** The workspace-wide entry made from the catalogue tile [catalogId]. */
const entry = (catalogId: string, enabled: boolean): McpServer => ({
  id: catalogId,
  name: catalogId,
  transport: "stdio",
  command: "npx",
  args: [],
  env: {},
  url: null,
  headers: {},
  enabled,
  folderKey: null,
  catalogId,
  wiring: "all",
  hasSecrets: false,
  claudeCodeSignIn: false,
});

/** Blender and Context7 on, Figma added but off; Playwright and Sentry not added yet. */
const MIXED = [entry("blender", true), entry("context7", true), entry("figma", false)];

const listing = (servers: McpServer[]): McpServersReply => ({ type: "mcpServers", servers, catalog: [] });

/** The asks a connector's switch makes, for a story to check. */
const asked = { add: fn(), save: fn(), enable: fn() };

/** An engine keeping the workspace's servers from [start] as the switches add and flip them. */
function engine(start: McpServer[]): NonNullable<BridgeMock["ask"]> {
  let kept = start;
  return {
    mcpServers: () => listing((kept = start)),
    addMcpServer: (body) => (asked.add(body), listing((kept = [...kept, entry(body.catalogId, true)]))),
    // A plugin's connector is saved as a server of its own, not made from a tile.
    saveMcpServer: (body) => (asked.save(body), listing((kept = [...kept, { ...entry(body.serverId, true), catalogId: null, transport: "http", url: body.url ?? null }]))),
    setMcpServerEnabled: (body) => (asked.enable(body), listing((kept = kept.map((s) => (s.id === body.serverId ? { ...s, enabled: body.enabled } : s))))),
    reloadChatServers: () => ({ type: "chatReload", relaunch: false }),
  };
}

/** The connector [id]'s switch, once the servers have answered. */
const switchOf = (id: string) =>
  waitFor(() => {
    const found = document.querySelector<HTMLElement>(`[role="switch"][data-setting="${id}"]`);
    if (!found) throw new Error(`no switch for ${id} yet`);
    return found;
  });

const AGENTS: ClaudeAgentsReply = {
  type: "claudeAgents",
  agents: [
    { name: "code-reviewer", description: "Reviews a change for correctness and style", model: "sonnet", folder: SAMPLE_FOLDERS[0] },
    { name: "test-writer", description: "Writes the missing tests for a module", model: null, folder: SAMPLE_FOLDERS[1] },
  ],
  projects: SAMPLE_FOLDERS.map((path) => ({ path, leaf: path.split("/").pop() })),
  models: ["opus", "sonnet", "haiku"],
};

const meta = {
  title: "Chat/PlusMenu",
  component: PlusMenu,
  args: { className: "", onFiles: fn(), research: false, onResearch: fn(), diagram: false, onDiagram: fn(), agents: true },
  argTypes: {
    research: { control: "boolean" },
    diagram: { control: "boolean" },
    agents: { control: "boolean" },
    className: { table: { disable: true } },
  },
  parameters: mocked({
    store: hubStore(),
    bridge: {
      ask: {
        ...engine(MIXED),
        claudeAgents: () => AGENTS,
      },
    },
  }),
  // The menu opens upward from the composer's corner.
  decorators: [
    (Story) => (
      <div style={{ paddingTop: 380 }}>
        <Story />
      </div>
    ),
  ],
  // Research and diagram mode hold their own switches, so a click on one shows; the callbacks still log.
  render: function Render(args) {
    const [research, setResearch] = useState(args.research);
    const [diagram, setDiagram] = useState(args.diagram);
    return (
      <PlusMenu
        {...args}
        research={research}
        onResearch={(on) => (setResearch(on), args.onResearch(on))}
        diagram={diagram}
        onDiagram={(on) => (setDiagram(on), args.onDiagram(on))}
      />
    );
  },
} satisfies Meta<typeof PlusMenu>;

export default meta;
type Story = StoryObj<typeof meta>;

const openMenu = async (canvasElement: HTMLElement) => {
  await userEvent.click(canvasElement.querySelector('[data-action="plus"]')!);
  return within(document.body).findByText(l10n.plus.blender);
};

/** Closed: the + button alone. */
export const Closed: Story = {};

/**
 * Open on a Claude chat: files, research mode, diagram mode, the connectors
 * (Blender and Context7 on, the rest off), agents and MCP servers.
 */
export const Open: Story = { play: async ({ canvasElement }) => void (await openMenu(canvasElement)) };

/** Research mode already on: its item is ticked. */
export const ResearchOn: Story = { args: { research: true }, play: Open.play };

/** Diagram mode already on: its item is ticked. */
export const DiagramOn: Story = { args: { diagram: true }, play: Open.play };

/** Blender the only connector switched on. */
export const BlenderOn: Story = {
  parameters: mocked({ bridge: { ask: { mcpServers: () => listing([entry("blender", true)]) } } }),
  play: Open.play,
};

/** A connector not added yet is added from the catalogue when it is switched on. */
export const ConnectorAdded: Story = {
  play: async ({ canvasElement }) => {
    await openMenu(canvasElement);
    await userEvent.click(await switchOf("sentry"));
    await waitFor(() => expect(asked.add).toHaveBeenCalledWith(expect.objectContaining({ type: "addMcpServer", catalogId: "sentry" })));
    await waitFor(async () => expect(await switchOf("sentry")).toHaveAttribute("aria-checked", "true"));
  },
};

/** A connector that is on is switched off in its entry, and stays in the workspace. */
export const ConnectorOff: Story = {
  play: async ({ canvasElement }) => {
    await openMenu(canvasElement);
    await userEvent.click(await switchOf("context7"));
    await waitFor(() => expect(asked.enable).toHaveBeenCalledWith(expect.objectContaining({ type: "setMcpServerEnabled", serverId: "context7", enabled: false })));
    await waitFor(async () => expect(await switchOf("context7")).toHaveAttribute("aria-checked", "false"));
    await expect(asked.add).not.toHaveBeenCalled();
  },
};

/** A plugin that pins a remote server of its own (`contributes.connectors`). */
const ACME: InstalledPlugin = {
  manifest: {
    format: "commandslate.plugin/1",
    id: "acme",
    name: "Acme",
    version: "1.0.0",
    icon: "rocket",
    contributes: { connectors: [{ id: "docs", title: "Acme docs", hint: "Search Acme's API reference and changelog", url: "https://mcp.acme.dev/mcp" }] },
  },
  dir: "/plugins/acme",
  enabled: true,
  runs: false,
  installedAt: "2026-12-13T00:00:00Z",
};

/**
 * A plugin's connector sits after the app's own, says which plugin pinned it,
 * and is saved as a remote server under the plugin's id when switched on.
 */
export const PluginConnector: Story = {
  decorators: [
    (Story) => {
      putPlugins({ installed: [ACME], stalled: {} });
      useEffect(() => () => putPlugins({ installed: null }), []);
      return <Story />;
    },
  ],
  play: async ({ canvasElement }) => {
    await openMenu(canvasElement);
    await within(document.body).findByText(l10n.plus.fromPlugin("Acme"));
    await userEvent.click(await switchOf("acme-docs"));
    await waitFor(() =>
      expect(asked.save).toHaveBeenCalledWith(
        expect.objectContaining({ type: "saveMcpServer", serverId: "acme-docs", isNew: true, transport: "http", url: "https://mcp.acme.dev/mcp" }),
      ),
    );
    await waitFor(async () => expect(await switchOf("acme-docs")).toHaveAttribute("aria-checked", "true"));
    await expect(asked.add).not.toHaveBeenCalled();
  },
};

/** The servers have not answered: the connectors show without their switches. */
export const ServersLoading: Story = {
  parameters: mocked({ bridge: { ask: { mcpServers: () => undefined } } }),
  play: Open.play,
};

/** A Codex, Grok or Google Antigravity chat: no Claude Code agents. */
export const WithoutAgents: Story = { args: { agents: false }, play: Open.play };

/** Diagram Mode switches diagram mode on and closes the menu. */
export const DiagramModeToggle: Story = {
  play: async ({ canvasElement, args }) => {
    await openMenu(canvasElement);
    await userEvent.click(document.querySelector('[data-action="plus-diagram"]')!);
    await expect(args.onDiagram).toHaveBeenCalledWith(true);
  },
};

/** Agents opens Claude Code's agent manager. */
export const AgentsOpen: Story = {
  parameters: { layout: "fullscreen" },
  play: async ({ canvasElement }) => {
    await openMenu(canvasElement);
    await userEvent.click(document.querySelector('[data-action="plus-agents"]')!);
    await within(document.body).findByText("code-reviewer");
  },
};

/** MCP servers opens the server manager. */
export const McpServersOpen: Story = {
  parameters: { layout: "fullscreen" },
  play: async ({ canvasElement }) => {
    await openMenu(canvasElement);
    await userEvent.click(document.querySelector('[data-action="plus-mcp"]')!);
  },
};
