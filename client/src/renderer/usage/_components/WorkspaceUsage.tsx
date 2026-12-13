// The usage detail's "This workspace" tab: what this space's own threads
// used today, this week and this month, the month's tokens by provider, and
// the way into the full Insights dialog. Read from the engine's `insights`
// (ins1), as the dialog reads it.
import { ChevronRight } from "lucide-react";
import { useMemo } from "react";

import { ProviderTokens } from "../../insights/_components/ProviderTokens.tsx";
import { money, tokens } from "../../insights/_lib/format.ts";
import { summarise, useInsights, type Summary } from "../../insights/_lib/insights.ts";
import { l10n } from "../../l10n.ts";
import { askFor } from "../../store.ts";
import { SurfaceMark } from "../../ui/SurfaceMark.tsx";
import styles from "./WorkspaceUsage.module.scss";

const t = l10n.insights;

export function WorkspaceUsage(props: { onGo?: () => void }) {
  const { threads, error } = useInsights();
  const read = useMemo(() => (threads ? { today: summarise(threads, "1"), week: summarise(threads, "7"), month: summarise(threads, "30") } : null), [threads]);
  // One measure across the three, so they read against each other.
  const byCost = (read?.month.costedTasks ?? 0) > 0;
  const amount = (s: Summary | undefined) => (!s ? t.noCostShort : byCost ? money(s.cost) : tokens(s.tokens));
  return (
    <>
      {error && !threads && <p className={styles.note}>{t.failed(error)}</p>}
      <div className={styles.stats}>
        <Stat label={t.usageToday} value={amount(read?.today)} />
        <Stat label={t.range7} value={amount(read?.week)} />
        <Stat label={t.range30} value={amount(read?.month)} />
      </div>
      {read && read.month.tasks.length === 0 && <p className={styles.note}>{t.emptyBody}</p>}
      {read && read.month.providers.length > 0 && <ProviderTokens compact providers={read.month.providers} />}
      <button className={styles.open} data-action="insights" onClick={() => (askFor("insights"), props.onGo?.())}>
        <SurfaceMark surface="insights" size={15} />
        <span className={styles.openLabel}>{t.open}</span>
        <ChevronRight size={14} />
      </button>
    </>
  );
}

function Stat(props: { label: string; value: string }) {
  return (
    <div className={styles.stat}>
      <span className={styles.statLabel}>{props.label}</span>
      <span className={styles.statValue}>{props.value}</span>
    </div>
  );
}
