// The engine's side of the composer's + menu (mcp1): the workspace's own MCP
// servers and their catalogue, Claude Code's project agents, and asking a
// running chat to start again on them once its turn is done.
import { l10n } from "../../l10n.ts";
import { ask, getState, notify } from "../../store.ts";

/** One of the workspace's servers, as the engine lists it. */
export type McpServer = {
  id: string;
  name: string;
  transport: "stdio" | "http" | "sse";
  command: string | null;
  args: string[];
  env: Record<string, string>;
  url: string | null;
  headers: Record<string, string>;
  enabled: boolean;
  folderKey: string | null;
  catalogId: string | null;
  wiring: "all" | string[];
  hasSecrets: boolean;
  claudeCodeSignIn: boolean;
};

/** One catalogue tile. */
export type McpTile = {
  id: string;
  name: string;
  blurb: string;
  docsUrl: string;
  transport: "stdio" | "http";
  command: string | null;
  args: string[];
  url: string | null;
  hostSlot: string | null;
  defaultHost: string | null;
  signIn: boolean;
  badge: string | null;
  runtime: string | null;
  notes: string[];
};

/** A server one of the workspace's folders declares, which no entry of the operator's names. */
type McpDiscovered = { name: string; folderName: string; summary: string; sourcePath: string };

export type McpListing = {
  servers: McpServer[];
  catalog: McpTile[];
  discovered?: McpDiscovered[];
  /** The workspace's "Wire workspace-discovered servers" switch. */
  workspaceServersWired?: boolean;
};

/** What a manual server is saved from. */
type McpFields = {
  id: string;
  isNew: boolean;
  folderKey?: string | null;
  name: string;
  transport: "stdio" | "http" | "sse";
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  url?: string;
  headers?: Record<string, string>;
  wiring?: "all" | string[];
};

export type ClaudeAgent = { name: string; description: string; model: string | null; folder: string };
export type AgentListing = { agents: ClaudeAgent[]; projects: { path: string; leaf: string }[]; models: string[]; createdAgentsDir?: boolean };

const workspace = () => {
  const dir = getState().workspaceDir;
  if (!dir) throw new Error("no workspace");
  return dir;
};

const listing = (reply: { servers: unknown[]; catalog: unknown[] }): McpListing => reply as unknown as McpListing;

export async function loadMcp(): Promise<McpListing> {
  return listing(await ask({ type: "mcpServers", workspaceDir: workspace() }, "mcpServers"));
}

export async function addFromCatalog(catalogId: string, host?: string): Promise<McpListing> {
  return listing(await ask({ type: "addMcpServer", workspaceDir: workspace(), catalogId, host: host?.trim() || undefined }, "mcpServers"));
}

export async function saveMcp(fields: McpFields): Promise<McpListing> {
  const { folderKey, id, ...rest } = fields;
  return listing(await ask({ type: "saveMcpServer", workspaceDir: workspace(), serverId: id, folderKey: folderKey ?? undefined, ...rest }, "mcpServers"));
}

export async function setMcpEnabled(server: McpServer, enabled: boolean): Promise<McpListing> {
  return listing(await ask({ type: "setMcpServerEnabled", workspaceDir: workspace(), serverId: server.id, folderKey: server.folderKey ?? undefined, enabled }, "mcpServers"));
}

export async function removeMcp(server: McpServer): Promise<McpListing> {
  return listing(await ask({ type: "removeMcpServer", workspaceDir: workspace(), serverId: server.id, folderKey: server.folderKey ?? undefined }, "mcpServers"));
}

export async function loadAgents(): Promise<AgentListing> {
  return (await ask({ type: "claudeAgents", workspaceDir: workspace() }, "claudeAgents")) as unknown as AgentListing;
}

export async function createAgent(values: { folder: string; name: string; description: string; model?: string; prompt: string }): Promise<AgentListing> {
  return (await ask({ type: "createClaudeAgent", workspaceDir: workspace(), ...values }, "claudeAgents")) as unknown as AgentListing;
}

/**
 * The open thread's chat starts again once its turn is done, on the servers
 * and agents as they are now; says so when it will. [said] is the notice.
 */
export async function reloadChat(said: string = l10n.mcp.reloaded): Promise<void> {
  const { workspaceDir, threadId } = getState();
  if (!workspaceDir || !threadId) return;
  try {
    const { relaunch } = await ask({ type: "reloadChatServers", workspaceDir, threadId }, "chatReload");
    if (relaunch) notify("success", [said]);
  } catch {
    // No chat to reload: the next one starts on the change anyway.
  }
}
