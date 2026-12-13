// The composer's + menu: files, research mode, diagram mode, the connectors,
// Claude Code's agents and the MCP servers. The managers it opens are dialogs
// that outlive the menu.
import { Bot, FlaskConical, Paperclip, Plus, Server, Workflow } from "lucide-react";
import { useMemo, useState } from "react";

import { l10n } from "../../l10n.ts";
import { AgentManager } from "../../agents/AgentManager.tsx";
import { McpManager } from "../../mcp/McpManager.tsx";
import { CONNECTORS, connectorOn, pluginConnectors, setConnector, type Connector } from "../../mcp/_lib/connectors.ts";
import { loadMcp, type McpListing } from "../../mcp/_lib/mcp.ts";
import { PluginIcon } from "../../plugins/_lib/iconSpec.tsx";
import { usePlugins } from "../../plugins/_lib/plugins.ts";
import { reportFailure } from "../../store.ts";
import { Menu, MenuItem, MenuSeparator } from "../../ui/Menu.tsx";
import { Switch } from "../../ui/Switch.tsx";
import styles from "./PlusMenu.module.scss";

export function PlusMenu(props: {
  className: string;
  onFiles: () => void;
  research: boolean;
  onResearch: (on: boolean) => void;
  /** Diagram mode: the agent draws the message as a diagram artefact in the chat. */
  diagram: boolean;
  onDiagram: (on: boolean) => void;
  /** Agents are Claude Code's: offered only on a Claude chat. */
  agents: boolean;
}) {
  const [open, setOpen] = useState<"agents" | "mcp" | null>(null);
  const [listed, setListed] = useState<McpListing | null>(null);
  const [busy, setBusy] = useState(false);
  const installed = usePlugins((s) => s.installed);
  const connectors = useMemo(() => [...CONNECTORS, ...pluginConnectors(installed)], [installed]);

  const load = () => void loadMcp().then(setListed, () => setListed(null));

  const toggle = async (connector: Connector, on: boolean) => {
    if (!listed || busy) return;
    setBusy(true);
    try {
      setListed(await setConnector(connector, on, listed));
    } catch (e) {
      reportFailure("mcp", (e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <div className={props.className}>
        <Menu
          up
          trigger={(shown, toggle) => (
            <button
              className={styles.trigger}
              title={l10n.plus.trigger}
              aria-expanded={shown}
              data-action="plus"
              onClick={() => {
                if (!shown) load();
                toggle();
              }}
            >
              <Plus size={17} />
            </button>
          )}
        >
          {(close) => (
            <div data-panel="plus-menu">
              <MenuItem icon={<Paperclip size={14} />} data-action="plus-files" onClick={() => (close(), props.onFiles())}>
                {l10n.plus.chooseFiles}
              </MenuItem>
              <MenuSeparator />
              <MenuItem icon={<FlaskConical size={14} />} checked={props.research} data-action="plus-research" onClick={() => (close(), props.onResearch(!props.research))}>
                {l10n.plus.researchMode}
              </MenuItem>
              <MenuItem icon={<Workflow size={14} />} checked={props.diagram} data-action="plus-diagram" onClick={() => (close(), props.onDiagram(!props.diagram))}>
                {l10n.plus.diagramMode}
              </MenuItem>
              <MenuSeparator />
              <div className={styles.heading}>{l10n.plus.connectors}</div>
              {connectors.map((connector) => (
                <ConnectorRow key={connector.id} connector={connector} listed={listed} onChange={(on) => void toggle(connector, on)} />
              ))}
              <MenuSeparator />
              {props.agents && (
                <MenuItem icon={<Bot size={14} />} data-action="plus-agents" onClick={() => (close(), setOpen("agents"))}>
                  {l10n.plus.agents}
                </MenuItem>
              )}
              <MenuItem icon={<Server size={14} />} data-action="plus-mcp" onClick={() => (close(), setOpen("mcp"))}>
                {l10n.plus.mcpServers}
              </MenuItem>
            </div>
          )}
        </Menu>
      </div>
      {open === "agents" && <AgentManager onClose={() => setOpen(null)} />}
      {open === "mcp" && <McpManager onClose={() => setOpen(null)} />}
    </>
  );
}

/** One connector: its icon, name and hint, which plugin pinned it if one did, and its switch once the servers have answered. */
function ConnectorRow({ connector, listed, onChange }: { connector: Connector; listed: McpListing | null; onChange: (on: boolean) => void }) {
  const { source } = connector;
  return (
    <div className={styles.connector} data-connector={connector.id}>
      {connector.icon.kind === "bundled" ? (
        <connector.icon.component size={14} className={styles.icon} />
      ) : (
        <PluginIcon icon={connector.icon.spec} size={14} className={styles.icon} />
      )}
      <span className={styles.lines}>
        <span>{connector.name}</span>
        <span className={styles.hint}>{connector.hint}</span>
        {source.kind === "plugin" && <span className={styles.hint}>{l10n.plus.fromPlugin(source.pluginName)}</span>}
      </span>
      {listed && <Switch on={connectorOn(connector, listed)} label={connector.name} data-setting={connector.id} onChange={onChange} />}
    </div>
  );
}
