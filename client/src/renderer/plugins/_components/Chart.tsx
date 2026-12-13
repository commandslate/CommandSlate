// The deck catalog's Chart: bar, line, area, pie and donut charts drawn as
// SVG in the app's own inks, its series in the --cs-chart-* hues in a fixed
// order. Lines run as smooth curves over a fading wash, bars carry a soft
// gradient, and marks grow in once as they first draw; when the numbers
// change every mark and the axis glide to the new ones together (none of it
// where motion is reduced). Hovering shows a row's values and dims the rest; a legend names
// two or more series (and every slice, with its figure); a table view gives
// the numbers to anyone the colours do not reach. Rows it cannot plot say so
// in a line rather than drawing nothing.
import { createComponentImplementation } from "@a2ui/react";
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode, type Ref } from "react";

import { l10n } from "../../l10n.ts";
import { cx } from "../../ui/cx.ts";
import { ChartApi, MAX_CHART_HEIGHT, MIN_CHART_HEIGHT } from "../_lib/apis.ts";
import { axisFormat, chartModel, labelStride, niceScale, pieSlices, smoothPath, stack, valueFormat, type ChartFormat, type ChartModel, type Slice } from "../_lib/chart.ts";
import { weightStyle } from "../_lib/weight.ts";
import styles from "./Chart.module.scss";

type ChartType = "bar" | "line" | "area" | "pie" | "donut";

const DEFAULT_HEIGHT = 200;
/** Before the first measure, and where nothing measures (a test's DOM). */
const FALLBACK_WIDTH = 480;
const TICK_FONT_PX = 11;
/** About how wide one character of an axis label is, for laying labels out before they are drawn. */
const CHAR_PX = 6.2;
/** A bar is never thicker than this; the rest of its band is air. */
const MAX_BAR_PX = 32;
/** Marks that grow in do so one after another, this far apart, up to [MAX_STAGGER_MS]. */
const STAGGER_MS = 40;
const MAX_STAGGER_MS = 400;
const stagger = (i: number) => ({ animationDelay: `${Math.min(MAX_STAGGER_MS, i * STAGGER_MS)}ms` });
/** Past this many series a line's end is not labelled; the legend names them. */
const MAX_DIRECT_LABELS = 4;
/** How far apart two end labels must sit to be drawn rather than stacked. */
const END_LABEL_GAP = 13;
/** The narrowest plot that still gives room to end labels. */
const MIN_LABELLED_PLOT = 200;
const tone = (i: number) => `var(--cs-chart-${(i % 8) + 1})`;
/** How long a change of numbers takes to glide in. */
const TWEEN_MS = 480;
/** How long the first draw's grow-in runs, after which marks only glide. */
const ARRIVE_MS = MAX_STAGGER_MS + 760;
const easeOut = (t: number) => 1 - (1 - t) ** 3;
const still = () =>
  typeof window === "undefined" || typeof window.requestAnimationFrame !== "function" || typeof window.matchMedia !== "function" || window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/**
 * [target]'s numbers as they are shown: when they change, each glides from
 * where it stands to where it is going, one that is new from [enter]. A
 * change mid-glide turns from wherever the numbers are, so nothing jumps.
 */
function useTween(target: Record<string, number>, enter = 0): Record<string, number> {
  const [shown, setShown] = useState(target);
  const now = useRef(target);
  const goalKey = JSON.stringify(target);
  useEffect(() => {
    const goal = JSON.parse(goalKey) as Record<string, number>;
    const from = now.current;
    const keys = Object.keys(goal);
    if (keys.length === Object.keys(from).length && keys.every((k) => from[k] === goal[k])) return;
    if (still()) {
      now.current = goal;
      setShown(goal);
      return;
    }
    const start = performance.now();
    let frame = 0;
    const step = (at: number) => {
      const t = easeOut(Math.min(1, (at - start) / TWEEN_MS));
      const next: Record<string, number> = {};
      for (const k of keys) {
        const a = from[k] ?? enter;
        next[k] = t >= 1 ? goal[k] : a + (goal[k] - a) * t;
      }
      now.current = next;
      setShown(next);
      if (t < 1) frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, [goalKey, enter]);
  return shown;
}

/** True once the first draw's grow-in is over: from then on marks only glide, and a mark that comes later never grows in on its own. */
function useArrived(): boolean {
  const [arrived, setArrived] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setArrived(true), ARRIVE_MS);
    return () => clearTimeout(t);
  }, []);
  return arrived;
}

/** The width [ref]'s box has, measured before the first paint so nothing is drawn at a guess and then jumps; it follows the box as it resizes. */
function useWidth(): [Ref<HTMLDivElement>, number] {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(FALLBACK_WIDTH);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const seen = () => {
      const w = el.getBoundingClientRect().width;
      if (w > 0) setWidth(Math.round(w));
    };
    seen();
    const watch = new ResizeObserver(seen);
    watch.observe(el);
    return () => watch.disconnect();
  }, []);
  return [ref, width];
}

/** A bar [w] wide from [base] to [end] (screen y), its data end rounded when [round]. */
function barPath(x: number, w: number, base: number, end: number, round: boolean): string {
  const r = round ? Math.min(4, w / 2, Math.abs(end - base)) : 0;
  const up = end < base;
  const e = up ? end + r : end - r;
  const corner = up ? -r : r;
  return [
    `M${x},${base}`,
    `L${x},${e}`,
    r ? `Q${x},${e + corner} ${x + r},${e + corner}` : "",
    `L${x + w - r},${e + corner}`,
    r ? `Q${x + w},${e + corner} ${x + w},${e}` : "",
    `L${x + w},${base}`,
    "Z",
  ].join(" ");
}

/** An annulus sector (a pie slice when [inner] is 0), clockwise from the top. */
function arcPath(cx: number, cy: number, outer: number, inner: number, start: number, end: number): string {
  const at = (r: number, a: number) => `${cx + r * Math.sin(a)},${cy - r * Math.cos(a)}`;
  const large = end - start > Math.PI ? 1 : 0;
  if (end - start >= Math.PI * 2 - 1e-6) end = start + Math.PI * 2 - 1e-4;
  const outerArc = `M${at(outer, start)} A${outer},${outer} 0 ${large} 1 ${at(outer, end)}`;
  if (inner <= 0) return `${outerArc} L${cx},${cy} Z`;
  return `${outerArc} L${at(inner, end)} A${inner},${inner} 0 ${large} 0 ${at(inner, start)} Z`;
}

/** A legend's key mirrors its mark: a short line for a line, a block for a bar, an area or a slice. */
function Legend(props: { items: { label: string; tone: number; value?: string }[]; lines: boolean }) {
  return (
    <ul className={styles.legend}>
      {props.items.map((item, i) => (
        <li key={i} className={styles.legendItem}>
          <span className={props.lines ? styles.lineKey : styles.swatch} style={{ background: tone(item.tone) }} />
          <span>{item.label}</span>
          {item.value && <span className={styles.legendValue}>{item.value}</span>}
        </li>
      ))}
    </ul>
  );
}

/** What a reader steps through with the arrow keys: [count] places, the one shown kept in [at]. */
function stepKeys(count: number, at: number | null, set: (i: number | null) => void) {
  return (e: KeyboardEvent<SVGSVGElement>) => {
    const next = e.key === "ArrowRight" || e.key === "ArrowDown" ? (at === null ? 0 : Math.min(count - 1, at + 1)) : e.key === "ArrowLeft" || e.key === "ArrowUp" ? (at === null ? 0 : Math.max(0, at - 1)) : e.key === "Home" ? 0 : e.key === "End" ? count - 1 : e.key === "Escape" ? null : undefined;
    if (next === undefined) return;
    e.preventDefault();
    set(next);
  };
}

function Table(props: { model: ChartModel; format: (n: number) => string; x: string }) {
  const { model, format } = props;
  return (
    <div className={styles.tableWrap}>
      <table className={styles.table}>
        <thead>
          <tr>
            <th scope="col">{props.x}</th>
            {model.series.map((s) => (
              <th key={s.key} scope="col">
                {s.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {model.labels.map((label, row) => (
            <tr key={row}>
              <th scope="row">{label}</th>
              {model.values.map((series, i) => (
                <td key={i}>{series[row] === null ? "–" : format(series[row]!)}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** A hover card at [left], [top] inside the plot, kept inside [width]. */
function Tip(props: { left: number; top: number; width: number; children: ReactNode }) {
  const flip = props.left > props.width / 2;
  return (
    <div
      className={styles.tip}
      style={{ top: props.top, ...(flip ? { right: props.width - props.left + 12 } : { left: props.left + 12 }) }}
      role="presentation"
    >
      {props.children}
    </div>
  );
}

/** One series in a hover card: a short line key, the value strong, the name after it. */
function TipRow(props: { tone: number; label: string; value: string }) {
  return (
    <div className={styles.tipRow}>
      <span className={styles.lineKey} style={{ background: tone(props.tone) }} />
      <span className={styles.tipValue}>{props.value}</span>
      <span className={styles.tipLabel}>{props.label}</span>
    </div>
  );
}

/** What a hover card says, for a screen reader while the arrow keys move it. */
function Readout(props: { text: string | null }) {
  return (
    <div className={styles.readout} aria-live="polite">
      {props.text}
    </div>
  );
}

function Cartesian(props: { type: "bar" | "line" | "area"; model: ChartModel; stacked: boolean; height: number; width: number; format: (n: number) => string; formatKind: ChartFormat | undefined; unit: string | undefined; label: string }) {
  const { type, model, height, width, format } = props;
  const id = useId();
  const fillOf = (s: number) => `url(#${CSS.escape(id)}-${type}-${s})`;
  const [hover, setHover] = useState<number | null>(null);
  const [keyed, setKeyed] = useState(false);
  const arrived = useArrived();
  const rows = model.labels.length;
  const stacked = props.stacked && model.series.length > 1 && type !== "line";
  // The axis is laid out for the numbers arriving; the marks and the axis's span glide there together.
  const finalStacks = useMemo(() => (stacked ? stack(model.values) : null), [stacked, model]);
  const all = finalStacks ? finalStacks.flat().flatMap((s) => [s.low, s.high]) : model.values.flat().filter((v): v is number => v !== null);
  const scale = niceScale(Math.min(...all), Math.max(...all), 4, all.every(Number.isInteger));
  const target = useMemo(() => {
    const t: Record<string, number> = { "@min": scale.min, "@max": scale.max };
    model.values.forEach((series, s) => series.forEach((v, i) => v !== null && (t[`${s}|${model.labels[i]}`] = v)));
    return t;
  }, [model, scale.min, scale.max]);
  const tween = useTween(target);
  // Each value as shown this frame, by series and row: a mark keeps its place by its row's label.
  const values = model.values.map((series, s) => series.map((v, i) => (v === null ? null : (tween[`${s}|${model.labels[i]}`] ?? 0))));
  const stacks = stacked ? stack(values) : null;
  const lo = tween["@min"] ?? scale.min;
  const hi = tween["@max"] ?? scale.max;
  const tick = axisFormat(scale.ticks, props.formatKind, props.unit);
  const tickWidth = Math.max(...scale.ticks.map((t) => tick(t).length)) * CHAR_PX;
  const top = 8;
  const bottom = 22;
  const left = Math.ceil(tickWidth) + 10;
  const plotH = Math.max(1, height - top - bottom);
  const y = (v: number) => top + (plotH * (hi - v)) / (hi - lo || 1);

  // A line's end carries its own label (the value for one series, the name
  // for two to four) where the ends sit apart and there is room; the legend
  // stays either way.
  const ends =
    type === "bar" || model.series.length > MAX_DIRECT_LABELS
      ? []
      : values.flatMap((series, s) => {
          const v = series[rows - 1];
          const final = model.values[s][rows - 1];
          if (v === null || final === null) return [];
          const text = model.series.length === 1 ? format(final) : model.series[s].label;
          return [{ s, at: y(stacks ? stacks[s][rows - 1].high : v), text: text.length > 18 ? `${text.slice(0, 17)}…` : text }];
        });
  const apart = [...ends].sort((a, b) => a.at - b.at).every((e, i, sorted) => i === 0 || e.at - sorted[i - 1].at >= END_LABEL_GAP);
  const endRoom = Math.max(0, ...ends.map((e) => e.text.length * CHAR_PX)) + 10;
  const labelled = ends.length > 0 && apart && width - left - endRoom >= MIN_LABELLED_PLOT;
  const firstBand = (width - left - 8) / Math.max(1, rows);
  const right = labelled ? Math.max(8, endRoom - firstBand / 2 + 8) : 8;
  const plotW = Math.max(1, width - left - right);
  const band = plotW / Math.max(1, rows);
  const cxOf = (i: number) => left + band * (i + 0.5);
  const base = y(0);
  const longest = Math.max(...model.labels.map((l) => l.length), 1);
  const stride = labelStride(rows, plotW, Math.min(longest, 16) * CHAR_PX + 8);
  const fit = (l: string) => (l.length > 16 ? `${l.slice(0, 15)}…` : l);

  const marks: ReactNode[] = [];
  if (type === "bar") {
    // Thin bars: at most 24px each, the band's leftover is air; touching bars part with a 2px gap.
    const per = stacked ? 1 : model.series.length;
    const gap = per > 1 ? 2 : 0;
    const barW = Math.max(1, Math.min(MAX_BAR_PX, (band * 0.72 - gap * (per - 1)) / per));
    const groupW = barW * per + gap * (per - 1);
    values.forEach((series, s) => {
      series.forEach((v, i) => {
        if (v === null || Math.abs(v) < 1e-9) return;
        const x0 = cxOf(i) - groupW / 2 + (stacked ? 0 : s * (barW + gap));
        if (stacks) {
          const { low, high } = stacks[s][i];
          const up = v > 0;
          // The segment furthest from the baseline on its side takes the round end; a 2px gap parts the others.
          const outer = !values.slice(s + 1).some((later) => Math.abs(later[i] ?? 0) > 1e-9 && Math.sign(later[i]!) === Math.sign(v));
          const near = y(up ? low : high);
          if (Math.abs(y(up ? high : low) - near) < 0.5) return;
          const far = y(up ? high : low);
          const away = up ? -1 : 1;
          const inset = Math.abs(far - near) > 3 ? 1 : 0;
          const from = near + ((up ? low : high) === 0 ? 0 : away * inset);
          const to = far - (outer ? 0 : away * inset);
          marks.push(<path key={`${s}:${i}`} d={barPath(x0, barW, from, to, outer)} fill={fillOf(s)} className={styles.bar} data-down={v < 0 || undefined} data-dim={(hover !== null && hover !== i) || undefined} style={stagger(i)} />);
        } else {
          marks.push(<path key={`${s}:${i}`} d={barPath(x0, barW, base, y(v), true)} fill={fillOf(s)} className={styles.bar} data-down={v < 0 || undefined} data-dim={(hover !== null && hover !== i) || undefined} style={stagger(i)} />);
        }
      });
    });
  } else {
    values.forEach((series, s) => {
      const highs = series.map((v, i) => (v === null ? null : stacks ? stacks[s][i].high : v));
      const lows = series.map((v, i) => (v === null ? null : stacks ? stacks[s][i].low : 0));
      const runs: number[][] = [];
      highs.forEach((v, i) => {
        if (v === null) return;
        const last = runs[runs.length - 1];
        if (last && last[last.length - 1] === i - 1) last.push(i);
        else runs.push([i]);
      });
      for (const [k, run] of runs.entries()) {
        const line = smoothPath(run.map((i) => [cxOf(i), y(highs[i]!)] as const));
        if (type === "area") {
          // Back along the lows, as smooth: the wash's floor is the series under it when stacked.
          const back = smoothPath([...run].reverse().map((i) => [cxOf(i), y(lows[i]!)] as const)).replace(/^M/, "L");
          marks.push(<path key={`a${s}:${k}`} d={`${line} ${back} Z`} fill={fillOf(s)} className={styles.wash} />);
        }
        marks.push(<path key={`l${s}:${k}`} d={line} pathLength={1} fill="none" stroke={tone(s)} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" className={styles.stroke} />);
        // A lone point has no line to show it: an 8px dot, ringed in the surface.
        if (run.length === 1) marks.push(<circle key={`p${s}:${k}`} cx={cxOf(run[0])} cy={y(highs[run[0]]!)} r={4} fill={tone(s)} className={styles.ring} />);
      }
    });
  }

  const onMove = (e: PointerEvent<SVGRectElement>) => {
    const box = e.currentTarget.ownerSVGElement?.getBoundingClientRect();
    if (!box) return;
    const i = Math.floor((e.clientX - box.left - left) / band);
    setKeyed(false);
    setHover(i >= 0 && i < rows ? i : null);
  };
  const readout =
    keyed && hover !== null
      ? [model.labels[hover], ...model.series.map((s, i) => `${s.label} ${model.values[i][hover] === null ? "–" : format(model.values[i][hover]!)}`)].join(", ")
      : null;

  return (
    <div className={styles.plot}>
      <svg
        width={width}
        height={height}
        role="img"
        aria-label={props.label}
        aria-roledescription={l10n.plugins.user.chartLabel(type)}
        className={styles.svg}
        data-arrived={arrived || undefined}
        tabIndex={0}
        onKeyDown={stepKeys(rows, hover, (i) => {
          setKeyed(true);
          setHover(i);
        })}
        onBlur={() => setHover(null)}
      >
        <defs>
          {model.series.map((_, s) => (
            <linearGradient key={s} id={`${id}-${type}-${s}`} x1="0" y1="0" x2="0" y2="1">
              {type === "bar" ? (
                <>
                  <stop offset="0" stopColor={tone(s)} />
                  <stop offset="1" stopColor={tone(s)} stopOpacity={0.62} />
                </>
              ) : (
                <>
                  <stop offset="0" stopColor={tone(s)} stopOpacity={0.3} />
                  <stop offset="1" stopColor={tone(s)} stopOpacity={0} />
                </>
              )}
            </linearGradient>
          ))}
        </defs>
        {/* A tick the gliding span has not reached yet waits outside the plot, unseen. */}
        {scale.ticks.map((t) =>
          y(t) < top - 0.5 || y(t) > top + plotH + 0.5 ? null : (
          <g key={t}>
            <line x1={left} x2={width - right} y1={y(t)} y2={y(t)} className={t === 0 ? styles.baseline : styles.grid} />
            <text x={left - 6} y={y(t)} dy="0.32em" textAnchor="end" className={styles.tick} fontSize={TICK_FONT_PX}>
              {tick(t)}
            </text>
          </g>
          ),
        )}
        {model.labels.map((l, i) =>
          i % stride === 0 ? (
            <text key={i} x={cxOf(i)} y={height - 6} textAnchor="middle" className={styles.tick} fontSize={TICK_FONT_PX}>
              {fit(l)}
            </text>
          ) : null,
        )}
        {marks}
        {labelled &&
          ends.map((e) => (
            <text key={`e${e.s}`} x={cxOf(rows - 1) + 8} y={e.at} dy="0.32em" className={styles.endLabel} fontSize={TICK_FONT_PX}>
              {e.text}
            </text>
          ))}
        {hover !== null && type !== "bar" && (
          <g>
            <line x1={cxOf(hover)} x2={cxOf(hover)} y1={top} y2={top + plotH} className={styles.crosshair} />
            {model.values.map((series, s) => {
              const v = values[s][hover];
              if (series[hover] === null || v === null) return null;
              const at = stacks ? stacks[s][hover].high : v;
              return <circle key={s} cx={cxOf(hover)} cy={y(at)} r={4} fill={tone(s)} className={styles.ring} />;
            })}
          </g>
        )}
        <rect x={left} y={top} width={plotW} height={plotH} fill="transparent" onPointerMove={onMove} onPointerLeave={() => setHover(null)} />
      </svg>
      {hover !== null && (
        <Tip left={cxOf(hover)} top={top} width={width}>
          <div className={styles.tipHead}>{model.labels[hover]}</div>
          {model.series.map((s, i) => {
            const v = model.values[i][hover];
            return <TipRow key={s.key} tone={i} label={s.label} value={v === null ? "–" : format(v)} />;
          })}
        </Tip>
      )}
      <Readout text={readout} />
    </div>
  );
}

function Pie(props: { donut: boolean; slices: Slice[]; height: number; width: number; format: (n: number) => string; label: string }) {
  const { slices, height, width, format } = props;
  const [hover, setHover] = useState<number | null>(null);
  const [keyed, setKeyed] = useState(false);
  const arrived = useArrived();
  const size = Math.min(height, width);
  const outer = size / 2 - 4;
  const inner = props.donut ? outer * 0.72 : 0;
  const cx = width / 2;
  const cy = height / 2;
  // A 2px gap between slices, as an angle at the rim.
  const pad = slices.length > 1 ? 1 / outer : 0;
  const total = slices.reduce((s, p) => s + p.value, 0);
  // Each slice's value glides by its label, and the angles follow from the values as shown, so the ring turns smoothly.
  const tween = useTween(useMemo(() => Object.fromEntries(slices.map((s) => [s.label, s.value])), [slices]));
  const sweep = slices.reduce((sum, s) => sum + (tween[s.label] ?? 0), 0) || 1;
  let turned = 0;
  const arcs = slices.map((s) => {
    const start = turned;
    turned += ((tween[s.label] ?? 0) / sweep) * Math.PI * 2;
    return { start, end: turned };
  });
  const shown = hover === null ? null : slices[hover];
  const mid = hover === null ? 0 : (arcs[hover].start + arcs[hover].end) / 2;
  const share = (n: number) => new Intl.NumberFormat(undefined, { style: "percent", maximumFractionDigits: 1 }).format(n);
  return (
    <div className={styles.plot}>
      <svg
        width={width}
        height={height}
        role="img"
        aria-label={props.label}
        className={styles.svg}
        data-arrived={arrived || undefined}
        tabIndex={0}
        onKeyDown={stepKeys(slices.length, hover, (i) => {
          setKeyed(true);
          setHover(i);
        })}
        onBlur={() => setHover(null)}
      >
        {slices.map((s, i) => (
          <path
            key={s.label}
            d={arcPath(cx, cy, outer, inner, arcs[i].start + pad, Math.max(arcs[i].start + pad, arcs[i].end - pad))}
            fill={tone(s.tone)}
            className={styles.slice}
            data-hot={hover === i || undefined}
            data-dim={(hover !== null && hover !== i) || undefined}
            style={{ transformOrigin: `${cx}px ${cy}px`, ...stagger(i) }}
            onPointerEnter={() => {
              setKeyed(false);
              setHover(i);
            }}
            onPointerLeave={() => setHover((h) => (h === i ? null : h))}
          />
        ))}
        {props.donut && (
          <>
            <text x={cx} y={cy} dy="0.1em" textAnchor="middle" className={styles.total}>
              {format(shown ? shown.value : total)}
            </text>
            <text x={cx} y={cy} dy="1.9em" textAnchor="middle" className={styles.totalCaption}>
              {shown ? shown.label : l10n.plugins.user.chartTotal}
            </text>
          </>
        )}
      </svg>
      {shown && (
        <Tip left={cx + Math.sin(mid) * outer * 0.6} top={Math.max(0, cy - Math.cos(mid) * outer * 0.6 - 20)} width={width}>
          <TipRow tone={shown.tone} label={shown.label} value={`${format(shown.value)} · ${share(shown.share)}`} />
        </Tip>
      )}
      <Readout text={keyed && shown ? `${shown.label}, ${format(shown.value)}, ${share(shown.share)}` : null} />
    </div>
  );
}

function ChartView(props: {
  type: ChartType;
  data: unknown;
  x: string;
  series: { key: string; label?: string }[];
  title: string;
  stacked: boolean;
  format: ChartFormat | undefined;
  unit: string | undefined;
  height: number | undefined;
  weight: unknown;
  ref: Ref<HTMLElement> | undefined;
}) {
  const [box, width] = useWidth();
  const [asTable, setAsTable] = useState(false);
  const model = useMemo(() => chartModel(props.data, props.x, props.series), [props.data, props.x, props.series]);
  const format = useMemo(() => valueFormat(props.format, props.unit), [props.format, props.unit]);
  const height = Math.min(MAX_CHART_HEIGHT, Math.max(MIN_CHART_HEIGHT, Number(props.height) || DEFAULT_HEIGHT));
  const round = props.type === "pie" || props.type === "donut";
  const slices = useMemo(() => (model && round ? pieSlices(model.labels, model.values[0], l10n.plugins.user.chartOther) : []), [model, round]);
  const label = props.title || l10n.plugins.user.chartLabel(props.type);
  const empty = !model || (round && slices.length === 0);
  const legend = round ? slices.map((s) => ({ label: s.label, tone: s.tone, value: format(s.value) })) : model && model.series.length > 1 ? model.series.map((s, i) => ({ label: s.label, tone: i })) : [];
  return (
    <figure ref={props.ref as Ref<HTMLElement>} className={styles.chart} style={weightStyle(props.weight)} data-chart={props.type}>
      <div className={styles.head}>
        {props.title && <figcaption className={styles.title}>{props.title}</figcaption>}
        {!empty && (
          <button type="button" className={styles.toggle} onClick={() => setAsTable((t) => !t)} aria-pressed={asTable}>
            {asTable ? l10n.plugins.user.chartShowChart : l10n.plugins.user.chartShowTable}
          </button>
        )}
      </div>
      <div ref={box} className={cx(styles.body, empty && styles.bodyEmpty)} style={empty || asTable ? undefined : { height }}>
        {empty ? (
          <span className={styles.empty}>{l10n.plugins.user.chartNoData}</span>
        ) : asTable ? (
          <Table model={model!} format={format} x={props.x} />
        ) : round ? (
          <Pie donut={props.type === "donut"} slices={slices} height={height} width={width} format={format} label={label} />
        ) : (
          <Cartesian type={props.type as "bar" | "line" | "area"} model={model!} stacked={props.stacked} height={height} width={width} format={format} formatKind={props.format} unit={props.unit} label={label} />
        )}
      </div>
      {!empty && !asTable && legend.length > 0 && <Legend items={legend} lines={props.type === "line"} />}
    </figure>
  );
}

export const PluginChart = createComponentImplementation(ChartApi, ({ props, accessibilityRef }) => (
  <ChartView
    type={props.type}
    data={props.data}
    x={props.x}
    series={props.series}
    title={props.title === undefined || props.title === null ? "" : String(props.title)}
    stacked={props.stacked === true}
    format={props.format}
    unit={props.unit}
    height={props.height}
    weight={props.weight}
    ref={accessibilityRef as Ref<HTMLElement> | undefined}
  />
));
