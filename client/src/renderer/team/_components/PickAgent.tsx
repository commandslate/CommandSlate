// A teammate that has no agent yet, opened: the agents whose CLI is on this
// machine, one click each. The teammate a new workspace starts with lands
// here when the engine could not settle it on a single installed CLI.
import { RefreshCw } from "lucide-react";
import { useEffect, useState } from "react";

import { l10n } from "../../l10n.ts";
import { ProviderLogo } from "../../providers/ProviderLogo.tsx";
import { isAddedAgent } from "../../providers/providers.ts";
import { pickTeammateTuning, recheckAgents, useStore } from "../../store.ts";
import { Button } from "../../ui/Button.tsx";
import { EmptyState } from "../../ui/EmptyState.tsx";
import styles from "./PickAgent.module.scss";

/** [name] is the open teammate's; the pick is saved on it and its chat opens. */
export function PickAgent(props: { name: string }) {
  const providers = useStore((s) => s.providers);
  // An engine from before trun2 runs a teammate on Claude Code alone.
  const everyHarness = useStore((s) => s.status?.capabilities?.includes("trun2") ?? false);
  const [picking, setPicking] = useState<string | null>(null);

  // A CLI installed since the app started counts: with just one, the engine's reread gives it that one.
  useEffect(() => void recheckAgents(), []);

  const offered = providers.filter((p) => (everyHarness ? !isAddedAgent(p.id) : p.id === "claude"));
  const installed = offered.filter((p) => p.installed);
  const pick = (provider: string) => {
    setPicking(provider);
    void pickTeammateTuning({ provider }).finally(() => setPicking(null));
  };

  if (installed.length === 0) {
    return (
      <EmptyState
        data-empty="no-agent"
        headline={l10n.teamNoAgentTitle(props.name)}
        action={
          <Button data-action="recheck-agents" onClick={() => void recheckAgents()}>
            <RefreshCw size={14} />
            {l10n.teamCheckAgain}
          </Button>
        }
      >
        <div className={styles.missing} aria-hidden>
          {offered.map((p) => (
            <span key={p.id} className={styles.mark}>
              <ProviderLogo id={p.id} size={20} />
            </span>
          ))}
        </div>
        {l10n.teamNoAgentBody(offered.map((p) => p.name))}
      </EmptyState>
    );
  }
  return (
    <EmptyState
      data-empty="pick-agent"
      headline={l10n.teamPickAgentTitle(props.name)}
      action={
        <div className={styles.agents}>
          {installed.map((p) => (
            <button
              key={p.id}
              type="button"
              className={styles.agent}
              disabled={picking !== null}
              data-picking={picking === p.id || undefined}
              data-action="pick-agent"
              data-agent={p.id}
              onClick={() => pick(p.id)}
            >
              <span className={styles.mark}>
                <ProviderLogo id={p.id} size={28} />
              </span>
              {p.name}
            </button>
          ))}
        </div>
      }
    >
      {l10n.teamPickAgentBody}
    </EmptyState>
  );
}
