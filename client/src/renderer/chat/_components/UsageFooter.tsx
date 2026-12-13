import { ChartNoAxesColumn } from "lucide-react";

import type { ChatTurnEnd } from "../../../engine/wire.ts";
import { l10n } from "../../l10n.ts";
import { contextFraction, detailLines, lastTurnLabel, readUsage } from "../_lib/usage.ts";
import styles from "./UsageFooter.module.scss";

/**
 * The turn number and what the last turn cost, as one quiet line, with how
 * full the model's context is at its right; the token breakdown is its
 * tooltip. Nothing before the first turn.
 */
export function UsageFooter(props: { turns?: ChatTurnEnd[]; turnCount?: number }) {
  const turn = props.turnCount ?? 0;
  const lastWithUsage = props.turns?.findLast((t) => t.usage);
  const usage = readUsage(lastWithUsage?.usage);
  const last = usage && lastTurnLabel(usage);
  if (turn === 0 && !last) return null;
  const full = usage && contextFraction(usage);
  const high = full !== undefined && full >= 0.8;
  return (
    <div className={styles.footer} title={usage ? detailLines(usage).join("\n") : undefined} data-part="usage">
      <ChartNoAxesColumn size={13} className={styles.icon} />
      <span className={styles.line}>{[turn > 0 && l10n.usageTurn(turn), last].filter(Boolean).join(" · ")}</span>
      {full !== undefined && (
        <span className={styles.gauge} data-high={high || undefined}>
          <span>{l10n.usageContext}</span>
          <span className={styles.bar}>
            <span className={styles.fill} style={{ width: `${Math.round(full * 100)}%` }} />
          </span>
          <span className={styles.percent}>{Math.round(full * 100)}%</span>
        </span>
      )}
    </div>
  );
}
