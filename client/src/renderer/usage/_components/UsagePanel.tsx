// The usage detail, in two tabs. "All usage" is the accounts': each signed-in
// harness, and a meter per limit window it reported, in the harness's own
// figures. "This workspace" is this space's own count (WorkspaceUsage), there
// when the engine reads Insights and a workspace is open.
import { useState } from "react";

import { l10n } from "../../l10n.ts";
import { ProviderLogo } from "../../providers/ProviderLogo.tsx";
import { useStore } from "../../store.ts";
import { caveat, meters, updated, type HarnessUsage } from "../usage.ts";
import { Meter } from "./Meter.tsx";
import styles from "./UsagePanel.module.scss";
import { WorkspaceUsage } from "./WorkspaceUsage.tsx";

type Scope = "all" | "workspace";
const SCOPES: Scope[] = ["all", "workspace"];
const SCOPE_KEY = "cs.usageScope";

export function UsagePanel(props: { harnesses: HarnessUsage[]; first: string; onGo?: () => void }) {
  const [picked, setPicked] = useState(props.first);
  const hasWorkspace = useStore((s) => s.workspaceDir !== null && s.status?.state === "ready" && s.status.capabilities?.includes("ins1") === true);
  const [scope, setScope] = useState<Scope>(() => (localStorage.getItem(SCOPE_KEY) === "workspace" ? "workspace" : "all"));
  const shown: Scope = hasWorkspace ? scope : "all";
  const pick = (next: Scope) => {
    localStorage.setItem(SCOPE_KEY, next);
    setScope(next);
  };
  const usage = props.harnesses.find((h) => h.provider === picked) ?? props.harnesses[0];
  if (!usage) return null;
  const note = caveat(usage);
  return (
    <div className={styles.panel} role="group" aria-label={l10n.usageDetail(usage.name)} data-panel="usage">
      <div className={styles.head}>
        <div className={styles.heading}>{l10n.usagePanelTitle}</div>
        {hasWorkspace && (
          <div className={styles.scopes} role="tablist" aria-label={l10n.usageScopeLabel}>
            {SCOPES.map((s) => (
              <button key={s} className={styles.scope} role="tab" aria-selected={s === shown} data-scope={s} onClick={() => pick(s)}>
                {l10n.usageScopes[s]}
              </button>
            ))}
          </div>
        )}
      </div>
      {shown === "workspace" ? (
        <WorkspaceUsage onGo={props.onGo} />
      ) : (
        <>
          <div className={styles.tabs} role="tablist">
            {props.harnesses.map((h) => (
              <button key={h.provider} className={styles.tab} role="tab" title={h.name} aria-selected={h.provider === usage.provider} data-tab={h.provider} onClick={() => setPicked(h.provider)}>
                <ProviderLogo id={h.provider} size={13} />
                {l10n.usageTabs[h.provider] ?? h.name}
              </button>
            ))}
          </div>
          <div className={styles.section}>{l10n.usageSection}</div>
          <p className={styles.note}>{l10n.usageFromCli}</p>
          {meters(usage).map((meter) => (
            <Meter key={meter.label} {...meter} />
          ))}
          {note && <p className={styles.note}>{note}</p>}
          <div className={styles.foot}>{updated(usage.readAtMs)}</div>
        </>
      )}
    </div>
  );
}
