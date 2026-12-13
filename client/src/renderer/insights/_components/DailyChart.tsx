// One bar per day, spend or tokens: a single series in the accent, so its
// title names it and there is no legend. Hovering a day's column shows its
// figures; the column is the hit target, wider than the bar.
import { useLayoutEffect, useRef, useState } from "react";

import { l10n } from "../../l10n.ts";
import { dayLabel, money, tokens } from "../_lib/format.ts";
import type { Day } from "../_lib/insights.ts";
import styles from "./DailyChart.module.scss";

const t = l10n.insights;
const HEIGHT = 180;
const AXIS = 22;
const GUTTER = 48;
/** Room above the tallest bar for its tick label. */
const TOP = 10;

/** A round ceiling for the axis: 1, 2 or 5 times a power of ten. */
function niceMax(v: number): number {
  if (v <= 0) return 1;
  const p = 10 ** Math.floor(Math.log10(v));
  return ([1, 2, 5, 10].find((m) => m * p >= v) ?? 10) * p;
}

export function DailyChart(props: { days: Day[]; measure: "cost" | "tokens" }) {
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [hover, setHover] = useState<number | null>(null);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const observer = new ResizeObserver(([entry]) => setWidth(entry!.contentRect.width));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  const { days, measure } = props;
  const value = (d: Day) => (measure === "cost" ? d.cost : d.tokens);
  const label = measure === "cost" ? money : tokens;
  const top = niceMax(Math.max(0, ...days.map(value)));
  const plotW = Math.max(0, width - GUTTER);
  const plotH = HEIGHT - AXIS - TOP;
  const col = days.length ? plotW / days.length : 0;
  // A 2px gap between bars, and never a bar wider than reads as a bar.
  const barW = Math.max(1, Math.min(28, col - 2));
  const y = (v: number) => TOP + plotH - (v / top) * plotH;
  const ticks = [0, top / 2, top];
  // A few day labels, evenly spaced, so they never collide.
  const every = Math.max(1, Math.ceil(days.length / Math.max(1, Math.floor(plotW / 72))));
  const tip = hover === null ? null : days[hover];
  return (
    <div className={styles.chart} ref={box} onMouseLeave={() => setHover(null)}>
      {width > 0 && (
        <svg width={width} height={HEIGHT} role="img" aria-label={measure === "cost" ? t.daily : t.dailyTokens}>
          {ticks.map((v) => (
            <g key={v}>
              <line className={v === 0 ? styles.baseline : styles.grid} x1={GUTTER} x2={width} y1={y(v)} y2={y(v)} />
              <text className={styles.tick} x={GUTTER - 8} y={y(v)} dy="0.32em" textAnchor="end">
                {label(v)}
              </text>
            </g>
          ))}
          {days.map((d, i) => {
            const v = value(d);
            const base = TOP + plotH;
            const h = Math.max(v > 0 ? 2 : 0, base - y(v));
            const x = GUTTER + i * col + (col - barW) / 2;
            const r = Math.min(4, barW / 2, h);
            return (
              <g key={d.day}>
                {h > 0 && (
                  <path
                    className={hover === null || hover === i ? styles.bar : styles.barDim}
                    // Rounded at the data end only, square on the baseline.
                    d={`M${x},${base} V${base - h + r} Q${x},${base - h} ${x + r},${base - h} H${x + barW - r} Q${x + barW},${base - h} ${x + barW},${base - h + r} V${base} Z`}
                  />
                )}
                {i % every === 0 && (
                  <text className={styles.tick} x={GUTTER + i * col + col / 2} y={HEIGHT - 6} textAnchor="middle">
                    {dayLabel(d.day, false)}
                  </text>
                )}
                <rect className={styles.hit} x={GUTTER + i * col} y={0} width={col} height={base} onMouseEnter={() => setHover(i)} />
              </g>
            );
          })}
        </svg>
      )}
      {tip && hover !== null && (
        <div className={styles.tip} style={{ left: Math.min(Math.max(GUTTER + hover * col + col / 2, 90), width - 90) }}>
          <div className={styles.tipDay}>{dayLabel(tip.day)}</div>
          {measure === "cost" && <div className={styles.tipValue}>{money(tip.cost)}</div>}
          <div className={measure === "cost" ? styles.tipSub : styles.tipValue}>{t.tokensCount(tokens(tip.tokens))}</div>
        </div>
      )}
    </div>
  );
}
