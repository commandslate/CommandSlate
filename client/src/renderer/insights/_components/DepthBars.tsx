// By thread depth: what a turn costs by how deep into its task it came, a
// bar per band on one scale beside its turns, its figure and its multiple of
// the first five turns. A band too thin to average shows a dash, never a zero.
import { l10n } from "../../l10n.ts";
import { money, ratio, tokens, whole } from "../_lib/format.ts";
import type { Band } from "../_lib/insights.ts";
import styles from "./DepthBars.module.scss";

const t = l10n.insights;

export function DepthBars({ bands, byCost }: { bands: Band[]; byCost: boolean }) {
  const perTurn = bands.map((b) => {
    const n = byCost ? b.costedTurns : b.turns;
    return n > 0 ? (byCost ? b.cost : b.tokens) / n : null;
  });
  const top = Math.max(...perTurn.map((v) => v ?? 0), 0);
  const first = perTurn[0] ?? null;
  return (
    <div className={styles.bands}>
      <div className={styles.head}>
        <span />
        <span />
        <span className={styles.num}>{t.colTurns}</span>
        <span className={styles.num}>{t.colPerTurn}</span>
        <span />
      </div>
      {bands.map((b, at) => {
        const v = perTurn[at] ?? null;
        return (
          <div key={at} className={styles.band}>
            <span className={styles.name}>{t.depthBands[at]}</span>
            <span className={styles.track}>{v !== null && top > 0 && <span className={styles.fill} style={{ width: `${Math.max(1, (v / top) * 100)}%` }} />}</span>
            <span className={styles.turns}>{whole(b.turns)}</span>
            <span className={styles.value}>{v === null ? t.noCostShort : byCost ? money(v) : tokens(v)}</span>
            <span className={styles.times}>{v !== null && first !== null && first > 0 ? ratio(v / first) : t.noCostShort}</span>
          </div>
        );
      })}
    </div>
  );
}
