// Settings > Connections > Agent accounts and MCP: each agent with its
// accounts and CLI (AgentAccounts), then the workspace's MCP servers.
import { useState } from "react";

import { l10n } from "../../l10n.ts";
import { useSetting } from "../../lib/settings.ts";
import { McpManager } from "../../mcp/McpManager.tsx";
import { Button } from "../../ui/Button.tsx";
import { Switch } from "../../ui/Switch.tsx";
import { Refusal } from "../../ui/Text.tsx";
import { useDefaultOf, useSave } from "../_lib/useSave.ts";
import { useWorkspaceSettings } from "../_lib/useWorkspaceSettings.ts";
import { AgentAccounts } from "./AgentAccounts.tsx";
import { SettingGroup, SettingRow } from "./SettingRow.tsx";

/** CLI updates (the whole app's), each agent's accounts, then this space's MCP servers. */
export function IntegrationsSection() {
  const workspace = useWorkspaceSettings();
  const [managing, setManaging] = useState(false);
  return (
    <>
      <CliUpdates />
      <AgentAccounts />

      <SettingGroup title={l10n.prefs.mcpServers} workspace>
        {/* The workspace notice sits on this row only: agent accounts above are machine-wide. */}
        <SettingRow
          name={l10n.prefs.wireMcp}
          about={workspace.ready ? l10n.prefs.wireMcpSubtitle : workspace.open ? l10n.settingsWorkspaceLoading : l10n.settingsWorkspaceNoWorkspace}
          disabled={!workspace.ready}
          words="mcp wire"
          {...workspace.defaultOf("wire_workspace_mcp_servers")}
        >
          <Switch
            on={workspace.flag("wire_workspace_mcp_servers", false)}
            label={l10n.prefs.wireMcp}
            disabled={!workspace.ready}
            data-setting="wire_workspace_mcp_servers"
            onChange={(on) => workspace.save("wire_workspace_mcp_servers", on)}
          />
        </SettingRow>
        <SettingRow name={l10n.prefs.manageMcp} disabled={!workspace.open} words="mcp add remove server">
          <Button data-action="manage-mcp" disabled={!workspace.open} onClick={() => setManaging(true)}>
            {l10n.prefs.manageMcp}
          </Button>
        </SettingRow>
        {workspace.refused && <Refusal>{workspace.refused}</Refusal>}
      </SettingGroup>
      {managing && <McpManager onClose={() => setManaging(false)} />}
    </>
  );
}

/** Whether the agent CLIs update themselves, the whole app's, above the agents it covers. */
function CliUpdates() {
  const autoUpdate = useSetting("agentCliAutoUpdate");
  const { refused, save } = useSave();
  const reset = useDefaultOf(save)("agentCliAutoUpdate");
  return (
    <SettingGroup>
      <SettingRow name={l10n.prefs.cliAutoUpdate} about={l10n.prefs.cliAutoUpdateSubtitle} words="cli update upgrade claude codex" {...reset}>
        <Switch on={autoUpdate} label={l10n.prefs.cliAutoUpdate} data-setting="agentCliAutoUpdate" onChange={(on) => save("agentCliAutoUpdate", on)} />
      </SettingRow>
      {refused && <Refusal>{refused}</Refusal>}
    </SettingGroup>
  );
}
