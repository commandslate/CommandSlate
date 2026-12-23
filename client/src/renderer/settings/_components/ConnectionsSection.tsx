import { useState } from "react";

import { l10n } from "../../l10n.ts";
import { useStore } from "../../store.ts";
import { Select } from "../../ui/Select.tsx";
import { AgentAccounts } from "./AgentAccounts.tsx";
import { GitHostsSection } from "./GitHostsSection.tsx";
import { IntegrationsSection } from "./IntegrationsSection.tsx";
import { LocalModelsSection } from "./LocalModelsSection.tsx";
import { OutsideAgentsSection } from "./OutsideAgentsSection.tsx";
import { SettingGroup, SettingPart, SettingRow } from "./SettingRow.tsx";

const LOCAL = "local";

/**
 * Settings > Connections: what CommandSlate connects to. Agent accounts and
 * MCP, the models that run here, the Git hosts' CLIs, and the outside agents that reach in, each a part a deep link
 * (`connections#outsideAgents`) lands on. With a paired computer connected
 * (env1) a picker at the top shows that computer's agent and git sign-ins
 * and models in this one's place: a thread run there uses those, not the ones here.
 */
export function ConnectionsSection() {
  const environments = useStore((s) => s.environments);
  const ready = environments.filter((e) => e.state === "ready");
  const [picked, setPicked] = useState(LOCAL);
  // A computer that went offline while picked falls back to this one.
  const on = ready.some((e) => e.id === picked) ? picked : LOCAL;
  const host = ready.find((e) => e.id === on);
  return (
    <>
      {ready.length > 0 && (
        <SettingGroup>
          <SettingRow
            name={l10n.environments.loginsComputer}
            about={host ? l10n.environments.loginsOnHost(host.name) : l10n.environments.loginsAbout}
            words="computer environment remote host laptop logins sign in"
          >
            <Select
              value={on}
              label={l10n.environments.loginsComputer}
              options={[{ value: LOCAL, label: l10n.environments.thisComputer }, ...ready.map((e) => ({ value: e.id, label: e.name }))]}
              onChange={setPicked}
            />
          </SettingRow>
        </SettingGroup>
      )}
      {host ? (
        // Keyed by computer: nothing read from one is shown as another's.
        <>
          <SettingPart id="integrations" title={l10n.settingsParts.integrations}>
            <AgentAccounts key={host.id} environmentId={host.id} />
          </SettingPart>
          <SettingPart id="localModels" title={l10n.settingsParts.localModels}>
            <LocalModelsSection key={host.id} environmentId={host.id} computer={host.name} />
          </SettingPart>
          <SettingPart id="gitHosts" title={l10n.settingsParts.gitHosts}>
            <GitHostsSection key={host.id} environmentId={host.id} />
          </SettingPart>
        </>
      ) : (
        <>
          <SettingPart id="integrations" title={l10n.settingsParts.integrations}>
            <IntegrationsSection />
          </SettingPart>
          <SettingPart id="localModels" title={l10n.settingsParts.localModels}>
            <LocalModelsSection />
          </SettingPart>
          <SettingPart id="gitHosts" title={l10n.settingsParts.gitHosts}>
            <GitHostsSection />
          </SettingPart>
          <SettingPart id="outsideAgents" title={l10n.settingsParts.outsideAgents}>
            <OutsideAgentsSection />
          </SettingPart>
        </>
      )}
    </>
  );
}
