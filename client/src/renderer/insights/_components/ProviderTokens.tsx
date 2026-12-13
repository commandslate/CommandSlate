// Tokens by provider: a row of figures per harness (input, output, cache
// read, cache write, total, share, cost) over one bar of its tokens cut by
// kind, on a scale the harnesses share. The column heads carry the kinds'
// colours, so they are the bar's legend.
import { l10n } from "../../l10n.ts";
import { ProviderLogo } from "../../providers/ProviderLogo.tsx";
import { useStore } from "../../store.ts";
import { money, share, tokens } from "../_lib/format.ts";
import type { ProviderShare } from "../_lib/insights.ts";
import styles from "./ProviderTokens.module.scss";

const t = l10n.insights;
const KINDS = ["input", "output", "cacheRead", "cacheWrite"] as const;
const HEADS = { input: t.colInput, output: t.colOutput, cacheRead: t.colCacheRead, cacheWrite: t.colCacheWrite };

export function ProviderTokens(props: { providers: ProviderShare[]; compact?: boolean }) {
  const known = useStore((s) => s.providers);
  const top = Math.max(...props.providers.map((p) => p.tokens), 0);
  const all = props.providers.reduce((a, p) => a + p.tokens, 0);
  return (
    <div className={styles.providers} data-compact={props.compact ? "" : undefined}>
      <div className={styles.head}>
        <span>{t.colProvider}</span>
        {KINDS.map((kind) => (
          <span key={kind} className={styles.kind} data-kind={kind}>
            <span className={styles.swatch} />
            {HEADS[kind]}
          </span>
        ))}
        <span className={styles.num}>{t.colTotal}</span>
        <span className={styles.num}>{t.colShare}</span>
        <span className={styles.num}>{t.colCost}</span>
      </div>
      {props.providers.map((p) => (
        <div key={p.provider} className={styles.provider} data-provider={p.provider}>
          <span className={styles.name}>
            <ProviderLogo id={p.provider} size={14} />
            <span className={styles.label}>{known.find((k) => k.id === p.provider)?.name ?? p.provider}</span>
          </span>
          {KINDS.map((kind) => (
            <span key={kind} className={styles.kind}>
              {tokens(p[kind])}
            </span>
          ))}
          <span className={styles.total}>{tokens(p.tokens)}</span>
          <span className={styles.share}>{share(p.tokens, all)}</span>
          <span className={styles.cost}>{p.costed ? money(p.cost) : t.noCostShort}</span>
          <span className={styles.track} title={t.tokenBreakdown(tokens(p.input), tokens(p.output), tokens(p.cacheRead), tokens(p.cacheWrite))}>
            {/* The bar's length is the harness's tokens against the largest; its parts stand 2px apart. */}
            <span className={styles.bar} style={{ width: `${top > 0 ? Math.max(2, (p.tokens / top) * 100) : 0}%` }}>
              {KINDS.map((kind) => p[kind] > 0 && <span key={kind} className={styles.part} data-kind={kind} style={{ flexGrow: p[kind] }} />)}
            </span>
          </span>
        </div>
      ))}
    </div>
  );
}
