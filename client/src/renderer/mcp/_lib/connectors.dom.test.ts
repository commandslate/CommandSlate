// The store the toggle asks through loads only on a page.
import "../../test/dom.ts";

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import type { PluginConnectorSpec } from "../../../shared/pluginConnectors.ts";
import type { InstalledPlugin } from "../../../shared/plugins.ts";
import { CONNECTORS, connectorOn, pluginConnectors } from "./connectors.ts";
import type { McpListing, McpServer } from "./mcp.ts";

/** The tile ids of the engine's catalogue, read from its source: each tile is built by `remote(id, …)` or `local(id, …)`. */
const catalogueIds = (): string[] => {
  const source = readFileSync(new URL("../../../../../rust/engine/src/mcp_servers.rs", import.meta.url), "utf8");
  const catalogue = source.slice(source.indexOf("pub const CATALOG"), source.indexOf("fn tile("));
  return [...catalogue.matchAll(/\.\.(?:remote|local)\("([a-z0-9-]+)"/g)].map((m) => m[1]);
};

const server = (catalogId: string, enabled: boolean, folderKey: string | null = null): McpServer => ({
  id: catalogId,
  name: catalogId,
  transport: "stdio",
  command: "npx",
  args: [],
  env: {},
  url: null,
  headers: {},
  enabled,
  folderKey,
  catalogId,
  wiring: "all",
  hasSecrets: false,
  claudeCodeSignIn: false,
});

const listing = (...servers: McpServer[]): McpListing => ({ servers, catalog: [] });

test("every connector is a catalogue tile, pinned once", () => {
  const tiles = catalogueIds();
  assert.ok(tiles.includes("blender"), "the catalogue source was not read");
  for (const { id, source } of CONNECTORS) assert.ok(source.kind === "catalogue" && tiles.includes(source.tileId), `no catalogue tile "${id}"`);
  assert.equal(new Set(CONNECTORS.map((c) => c.id)).size, CONNECTORS.length);
});

test("the pinned connectors, in the menu's order, each with a hint and notices that name it", () => {
  assert.deepEqual(
    CONNECTORS.map((c) => c.id),
    ["playwright", "sentry", "figma", "context7", "blender"],
  );
  for (const { id, name, hint, on, off } of CONNECTORS) {
    assert.ok(name && hint, `${id} needs a name and a hint`);
    assert.ok(on.startsWith(`${name} is on.`) && off.startsWith(`${name} is off.`), `${id}'s notices should name it`);
  }
});

test("Blender keeps its place and its strings", () => {
  const blender = CONNECTORS.find((c) => c.id === "blender");
  assert.ok(blender);
  assert.equal(blender.name, "Blender");
  assert.equal(blender.on, "Blender is on. The chat restarts to load it once this reply is done; the conversation is kept.");
});

test("a connector is on only through its enabled, workspace-wide entry", () => {
  const [connector] = CONNECTORS;
  assert.equal(connectorOn(connector, null), false);
  assert.equal(connectorOn(connector, listing()), false);
  assert.equal(connectorOn(connector, listing(server(connector.id, false))), false);
  assert.equal(connectorOn(connector, listing(server(connector.id, true, "/some/folder"))), false);
  assert.equal(connectorOn(connector, listing(server(connector.id, true))), true);
});

const plugin = (enabled: boolean, connectors: PluginConnectorSpec[]): InstalledPlugin => ({
  manifest: { format: "commandslate.plugin/1", id: "acme", name: "Acme", version: "1.0.0", icon: "rocket", contributes: { connectors } },
  dir: "/plugins/acme",
  enabled,
  runs: false,
  installedAt: "2026-12-13T00:00:00Z",
});

const docs: PluginConnectorSpec = { id: "docs", title: "Acme docs", hint: "Search Acme's API reference", url: "https://mcp.acme.dev/mcp" };

test("a plugin that is on pins its connectors, saved under its own id, with its icon when they name none", () => {
  const [pinnedDocs, ...rest] = pluginConnectors([plugin(true, [docs, { ...docs, id: "status", icon: "activity" }])]);
  assert.equal(rest.length, 1);
  assert.equal(pinnedDocs.id, "acme-docs");
  assert.deepEqual(pinnedDocs.icon, { kind: "named", spec: "rocket" });
  assert.deepEqual(rest[0].icon, { kind: "named", spec: "activity" });
  assert.equal(pinnedDocs.on, "Acme docs is on. The chat restarts to load it once this reply is done; the conversation is kept.");
  assert.deepEqual(pinnedDocs.source, { kind: "plugin", pluginName: "Acme", serverId: "acme-docs", url: "https://mcp.acme.dev/mcp" });
  assert.deepEqual(pluginConnectors([plugin(false, [docs])]), []);
  assert.deepEqual(pluginConnectors(null), []);
});

test("a plugin's connector is on through its own server entry, never a catalogue tile's of the same id", () => {
  const [connector] = pluginConnectors([plugin(true, [docs])]);
  const own = { ...server("acme-docs", true), catalogId: null };
  assert.equal(connectorOn(connector, listing(own)), true);
  assert.equal(connectorOn(connector, listing({ ...own, enabled: false })), false);
  assert.equal(connectorOn(connector, listing(server("acme-docs", true))), false);
});
