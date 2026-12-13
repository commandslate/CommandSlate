// Sample MCP servers and catalogue tiles for the MCP stories, and an engine
// that keeps one workspace's servers as a story adds, edits, switches and
// removes them.
import type { McpListing, McpServer, McpTile } from "../../src/renderer/mcp/_lib/mcp.ts";
import type { BridgeMock } from "./bridge.ts";

const server = (fields: Partial<McpServer> & Pick<McpServer, "id" | "name">): McpServer => ({
  transport: "stdio",
  command: null,
  args: [],
  env: {},
  url: null,
  headers: {},
  enabled: true,
  folderKey: null,
  catalogId: null,
  wiring: "all",
  hasSecrets: false,
  claudeCodeSignIn: false,
  ...fields,
});

export const SAMPLE_SERVERS: McpServer[] = [
  server({ id: "github", name: "GitHub", transport: "http", url: "https://api.example.com/mcp/github", catalogId: "github", claudeCodeSignIn: true }),
  server({ id: "postgres", name: "Postgres", command: "npx", args: ["-y", "@example/mcp-postgres", "postgres://localhost/acme"], env: { PGUSER: "acme" }, hasSecrets: true }),
  server({ id: "docs-search", name: "Docs search", command: "uvx", args: ["docs-search-mcp"], folderKey: "/Users/sample/Workspaces/acme/acme-web", wiring: ["claude", "codex"] }),
  server({ id: "playwright", name: "Playwright", command: "npx", args: ["@example/mcp-playwright"], enabled: false, wiring: [] }),
];

const tile = (fields: Partial<McpTile> & Pick<McpTile, "id" | "name" | "blurb">): McpTile => ({
  docsUrl: "https://docs.example.com/mcp",
  transport: "stdio",
  command: null,
  args: [],
  url: null,
  hostSlot: null,
  defaultHost: null,
  signIn: false,
  badge: null,
  runtime: null,
  notes: [],
  ...fields,
});

export const SAMPLE_CATALOG: McpTile[] = [
  tile({
    id: "github",
    name: "GitHub",
    blurb: "Issues, pull requests and code search on GitHub.",
    transport: "http",
    url: "https://api.example.com/mcp/github",
    signIn: true,
    badge: "Sign in",
    notes: ["Signs in with Claude Code the first time an agent uses it."],
  }),
  tile({
    id: "blender",
    name: "Blender",
    blurb: "Drive a running Blender: build scenes, look at renders.",
    command: "uvx",
    args: ["blender-mcp"],
    runtime: "uv",
    notes: ["Blender must be open with its add-on enabled."],
  }),
  tile({
    id: "gitlab",
    name: "GitLab",
    blurb: "Merge requests, issues and pipelines on GitLab, including a self-managed one.",
    transport: "http",
    url: "https://gitlab.example.com/api/v4/mcp",
    hostSlot: "host",
    defaultHost: "gitlab.example.com",
    badge: "Self-managed",
    notes: ["Point the host at your own instance.", "A personal access token is asked for in the desktop app."],
  }),
  tile({ id: "sentry", name: "Sentry", blurb: "Errors and releases from Sentry.", transport: "http", url: "https://mcp.example.com/sentry", notes: [] }),
];

export const SAMPLE_LISTING: McpListing = { servers: SAMPLE_SERVERS, catalog: SAMPLE_CATALOG };

/** The workspace's servers as the engine keeps them; every list starts again from [servers]. */
export function mcpAsks(servers: McpServer[] = SAMPLE_SERVERS, catalog: McpTile[] = SAMPLE_CATALOG): NonNullable<BridgeMock["ask"]> {
  let kept = servers;
  const reply = () => ({ type: "mcpServers" as const, servers: kept, catalog });
  const same = (s: McpServer, id: string, folderKey: string | undefined) => s.id === id && (s.folderKey ?? undefined) === folderKey;
  return {
    mcpServers: () => {
      kept = [...servers];
      return reply();
    },
    setMcpServerEnabled: (body) => {
      kept = kept.map((s) => (same(s, body.serverId, body.folderKey) ? { ...s, enabled: body.enabled } : s));
      return reply();
    },
    removeMcpServer: (body) => {
      kept = kept.filter((s) => !same(s, body.serverId, body.folderKey));
      return reply();
    },
    addMcpServer: (body) => {
      const from = catalog.find((t) => t.id === body.catalogId);
      if (from) kept = [...kept, server({ id: from.id, name: from.name, transport: from.transport, command: from.command, args: from.args, url: from.url, catalogId: from.id })];
      return reply();
    },
    saveMcpServer: (body) => {
      const saved = server({
        id: body.serverId,
        name: body.name ?? body.serverId,
        transport: body.transport ?? "stdio",
        command: body.command ?? null,
        args: body.args ?? [],
        env: body.env ?? {},
        url: body.url ?? null,
        headers: body.headers ?? {},
        folderKey: body.folderKey ?? null,
        wiring: (body.wiring as McpServer["wiring"] | undefined) ?? "all",
      });
      kept = kept.some((s) => same(s, body.serverId, body.folderKey)) ? kept.map((s) => (same(s, body.serverId, body.folderKey) ? saved : s)) : [...kept, saved];
      return reply();
    },
  };
}
