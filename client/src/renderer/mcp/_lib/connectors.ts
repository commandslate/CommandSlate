// The composer's + > Connectors: MCP servers pinned for a one-click switch.
// A connector is a server, where it comes from, and how the menu shows it.
// Two sources feed the menu, and the toggle is the same for both:
// - the app's own picks from the engine's catalogue (`CATALOG` in
//   rust/engine/src/mcp_servers.rs, which says how each is added): to pin
//   another tile, add it to CONNECTORS with `pinned` and its strings to
//   `l10n.plus`;
// - remote servers an installed plugin declares in `contributes.connectors`
//   (shared/pluginConnectors.ts), shown while the plugin is on.
import { BookMarked, Box, Bug, Globe, Palette, type LucideIcon } from "lucide-react";

import type { InstalledPlugin, IconSpec } from "../../../shared/plugins.ts";
import { connectorServerId, type PluginConnectorSpec } from "../../../shared/pluginConnectors.ts";
import { l10n } from "../../l10n.ts";
import { addFromCatalog, reloadChat, saveMcp, setMcpEnabled, type McpListing, type McpServer } from "./mcp.ts";

/** Where a connector's server comes from, and so how it is added the first time. */
export type ConnectorSource =
  /** A tile of the engine's catalogue, added from it by id. */
  | { kind: "catalogue"; tileId: string }
  /** A remote server a plugin declares, saved as a server of its own. */
  | { kind: "plugin"; pluginName: string; serverId: string; url: string };

/**
 * The app's own connectors bring a Lucide component from the bundle, drawn at
 * once; a plugin names its icon (a Lucide name, or names in each pack), which
 * is looked up when the menu draws it.
 */
export type ConnectorIcon = { kind: "bundled"; component: LucideIcon } | { kind: "named"; spec: IconSpec };

export type Connector = {
  /** Unique in the menu: the tile's id, or the server id a plugin's connector is saved under. */
  id: string;
  icon: ConnectorIcon;
  /** The row's name, and its switch's label. */
  name: string;
  /** The line under the name: what agents get, and any catch to know before switching it on. */
  hint: string;
  /** The notices once it is switched on or off: the chat restarts on the change. */
  on: string;
  off: string;
  source: ConnectorSource;
};

/** A catalogue tile pinned with the usual on and off notices. */
export const pinned = (id: string, icon: LucideIcon, name: string, hint: string): Connector => ({
  id,
  icon: { kind: "bundled", component: icon },
  name,
  hint,
  on: l10n.plus.connectorOn(name),
  off: l10n.plus.connectorOff(name),
  source: { kind: "catalogue", tileId: id },
});

export const CONNECTORS: readonly Connector[] = [
  pinned("playwright", Globe, l10n.plus.playwright, l10n.plus.playwrightHint),
  pinned("sentry", Bug, l10n.plus.sentry, l10n.plus.sentryHint),
  pinned("figma", Palette, l10n.plus.figma, l10n.plus.figmaHint),
  pinned("context7", BookMarked, l10n.plus.context7, l10n.plus.context7Hint),
  { ...pinned("blender", Box, l10n.plus.blender, l10n.plus.blenderHint), on: l10n.plus.blenderOn, off: l10n.plus.blenderOff },
];

/** [spec] of [plugin] as a connector, with the plugin's icon when it names none. */
export function fromPlugin(plugin: InstalledPlugin["manifest"], spec: PluginConnectorSpec): Connector {
  const serverId = connectorServerId(plugin.id, spec.id);
  return {
    id: serverId,
    icon: { kind: "named", spec: spec.icon ?? plugin.icon ?? "plug" },
    name: spec.title,
    hint: spec.hint,
    on: l10n.plus.connectorOn(spec.title),
    off: l10n.plus.connectorOff(spec.title),
    source: { kind: "plugin", pluginName: plugin.name, serverId, url: spec.url },
  };
}

/** The connectors the plugins that are on declare, in their order. */
export const pluginConnectors = (installed: readonly InstalledPlugin[] | null): Connector[] =>
  (installed ?? []).filter((p) => p.enabled).flatMap((p) => (p.manifest.contributes?.connectors ?? []).map((spec) => fromPlugin(p.manifest, spec)));

/** The workspace-wide entry a connector made, not one a folder keeps for itself. */
function entryFor(connector: Connector, listed: McpListing | null): McpServer | undefined {
  const { source } = connector;
  return listed?.servers.find(
    (s) => s.folderKey === null && (source.kind === "catalogue" ? s.catalogId === source.tileId : s.catalogId === null && s.id === source.serverId),
  );
}

export const connectorOn = (connector: Connector, listed: McpListing | null): boolean => entryFor(connector, listed)?.enabled ?? false;

/** Adds a connector's server for the first time, switched on. */
function add(connector: Connector): Promise<McpListing> {
  const { source } = connector;
  return source.kind === "catalogue"
    ? addFromCatalog(source.tileId)
    : saveMcp({ id: source.serverId, isNew: true, name: connector.name, transport: "http", url: source.url });
}

/**
 * Switches a connector: added the first time it goes on, enabled or disabled
 * after that. The open chat then restarts on it.
 */
export async function setConnector(connector: Connector, on: boolean, listed: McpListing): Promise<McpListing> {
  const there = entryFor(connector, listed);
  const next = there ? await setMcpEnabled(there, on) : on ? await add(connector) : listed;
  await reloadChat(on ? connector.on : connector.off);
  return next;
}
