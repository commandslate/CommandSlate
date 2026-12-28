import { l10n } from "../../l10n.ts";
import { AcpAgentsGroup } from "./AcpAgentsGroup.tsx";
import { AgentAccounts } from "./AgentAccounts.tsx";
import { GitHostsSection } from "./GitHostsSection.tsx";
import { IntegrationsSection } from "./IntegrationsSection.tsx";
import { OutsideAgentsSection } from "./OutsideAgentsSection.tsx";
import { PerComputer } from "./PerComputer.tsx";
import { SettingPart } from "./SettingRow.tsx";

/**
 * Settings > Connections: what CommandSlate connects to. Agent accounts and
 * MCP, the Git hosts' CLIs, and the outside agents that reach in, each a part
 * a deep link (`connections#outsideAgents`) lands on. A paired computer's
 * page has its agents, their sign-ins and git's only.
 */
/** The agents themselves: each one's sign-in and accounts, and the ones added by their command. */
export function ProvidersSection() {
  return (
    <PerComputer about={l10n.environments.loginsAbout} aboutHost={l10n.environments.loginsOnHost}>
      {(host) => (
        <SettingPart id="integrations" title={l10n.settingsParts.integrations}>
          {host ? <AgentAccounts environmentId={host.id} /> : <IntegrationsSection />}
          <AcpAgentsGroup environmentId={host?.id} />
        </SettingPart>
      )}
    </PerComputer>
  );
}

export function ConnectionsSection() {
  return (
    <PerComputer about={l10n.environments.loginsAbout} aboutHost={l10n.environments.loginsOnHost}>
      {(host) => (
        <>
          <SettingPart id="gitHosts" title={l10n.settingsParts.gitHosts}>
            <GitHostsSection environmentId={host?.id} />
          </SettingPart>
          {!host && (
            <SettingPart id="outsideAgents" title={l10n.settingsParts.outsideAgents}>
              <OutsideAgentsSection />
            </SettingPart>
          )}
        </>
      )}
    </PerComputer>
  );
}
