// What a Chart draws, worked out from its rows without the DOM: the values
// per series, the value axis's ticks, the number format, and a pie's slices.
// Anything an agent wrote that is not a number is a gap, never a throw.
import { MAX_CHART_SERIES } from "./apis.ts";

export type ChartFormat = "number" | "compact" | "percent";

type ChartSeries = { key: string; label: string };

/** The rows as the chart reads them: a label per row, and each series' value per row (null where it has none). */
export type ChartModel = { labels: string[]; series: ChartSeries[]; values: (number | null)[][] };

const asNumber = (v: unknown): number | null => {
  const n = typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v) : NaN;
  return Number.isFinite(n) ? n : null;
};

const asLabel = (v: unknown): string => (v === undefined || v === null ? "" : typeof v === "object" ? JSON.stringify(v) : String(v));

/**
 * [data] read as rows under [x] and [series], or null when there is nothing
 * to plot: not a list, or no row with a number for any series.
 */
export function chartModel(data: unknown, x: string, series: readonly { key: string; label?: string }[]): ChartModel | null {
  if (!Array.isArray(data)) return null;
  const rows = data.filter((r): r is Record<string, unknown> => r !== null && typeof r === "object" && !Array.isArray(r));
  const shown = series.slice(0, MAX_CHART_SERIES).map((s) => ({ key: s.key, label: s.label?.trim() || s.key }));
  const values = shown.map((s) => rows.map((r) => asNumber(r[s.key])));
  if (!values.some((v) => v.some((n) => n !== null))) return null;
  return { labels: rows.map((r) => asLabel(r[x])), series: shown, values };
}

/** Each row's stacked top and bottom per series, positives up from 0 and negatives down. */
export function stack(values: (number | null)[][]): { low: number; high: number }[][] {
  const rows = values[0]?.length ?? 0;
  const up = new Array<number>(rows).fill(0);
  const down = new Array<number>(rows).fill(0);
  return values.map((series) =>
    series.map((v, i) => {
      const n = v ?? 0;
      if (n >= 0) {
        const low = up[i];
        up[i] += n;
        return { low, high: up[i] };
      }
      const high = down[i];
      down[i] += n;
      return { low: down[i], high };
    }),
  );
}

/** The value axis's range and its round ticks, always holding 0. */
export function niceScale(lowest: number, highest: number, count = 4, whole = false): { min: number; max: number; ticks: number[] } {
  let lo = Math.min(0, lowest);
  let hi = Math.max(0, highest);
  if (lo === hi) hi = lo + 1;
  const raw = (hi - lo) / count;
  const magnitude = 10 ** Math.floor(Math.log10(raw));
  const nice = ([1, 2, 2.5, 5, 10].find((m) => m * magnitude >= raw) ?? 10) * magnitude;
  // Counts step by whole numbers: never 0.25 of an issue.
  const step = whole ? Math.max(1, Math.ceil(nice)) : nice;
  lo = Math.floor(lo / step) * step;
  hi = Math.ceil(hi / step) * step;
  const ticks: number[] = [];
  for (let t = lo; t <= hi + step / 2; t += step) ticks.push(Math.abs(t) < step / 1e6 ? 0 : Number(t.toPrecision(12)));
  return { min: lo, max: hi, ticks };
}

/** How a value is written on the axis and in the tooltip; [unit] follows it, spaced when it is a word. */
export function valueFormat(format: ChartFormat | undefined, unit: string | undefined): (n: number) => string {
  const options: Intl.NumberFormatOptions =
    format === "percent"
      ? { style: "percent", maximumFractionDigits: 1 }
      : format === "compact"
        ? { notation: "compact", maximumFractionDigits: 1 }
        : { maximumFractionDigits: 2 };
  const number = new Intl.NumberFormat(undefined, options);
  const tail = unit ? (/^\p{L}/u.test(unit) ? ` ${unit}` : unit) : "";
  return (n) => `${number.format(n)}${tail}`;
}

/**
 * How an axis writes its [ticks]: as [valueFormat] does, except that plain
 * numbers turn compact (0, 10K, 20K) on an axis that reaches 10,000, one
 * style for the whole axis.
 */
export function axisFormat(ticks: readonly number[], format: ChartFormat | undefined, unit: string | undefined): (n: number) => string {
  const big = ticks.some((t) => Math.abs(t) >= 10_000);
  return valueFormat(big && (format === undefined || format === "number") ? "compact" : format, unit);
}

export type Slice ={ label: string; value: number; share: number; start: number; end: number; tone: number };

/**
 * A pie's slices from one series: the positive values in the rows' own order,
 * the smallest folded into [other] (last) past [max] so no slice takes a ninth
 * colour. A slice keeps its place and colour however its value moves, so a
 * change of numbers never swaps two slices. Angles run clockwise from the top,
 * in radians.
 */
export function pieSlices(labels: readonly string[], values: readonly (number | null)[], other: string, max = MAX_CHART_SERIES): Slice[] {
  const parts = labels.map((label, i) => ({ label, value: values[i] ?? 0 })).filter((p) => p.value > 0);
  const folded = parts.length > max ? new Set([...parts].sort((a, b) => b.value - a.value).slice(max - 1)) : new Set<(typeof parts)[number]>();
  const kept = parts.filter((p) => !folded.has(p));
  if (folded.size > 0) kept.push({ label: other, value: [...folded].reduce((s, p) => s + p.value, 0) });
  const total = kept.reduce((s, p) => s + p.value, 0);
  let at = 0;
  return kept.map((p, tone) => {
    const share = total > 0 ? p.value / total : 0;
    const start = at;
    at += share * Math.PI * 2;
    return { ...p, share, start, end: at, tone };
  });
}

/**
 * A smooth path through [points] (screen x rising) that never overshoots
 * them: monotone cubic (Fritsch-Carlson), so a curve peaks only where the
 * data does. One point is a lone move; two, a straight line.
 */
export function smoothPath(points: readonly (readonly [number, number])[]): string {
  const n = points.length;
  if (n === 0) return "";
  const [x0, y0] = points[0];
  if (n < 3) return points.map(([x, y], i) => `${i === 0 ? "M" : "L"}${x},${y}`).join(" ");
  const dx = points.slice(1).map(([x], i) => x - points[i][0]);
  const slope = points.slice(1).map(([, y], i) => (dx[i] === 0 ? 0 : (y - points[i][1]) / dx[i]));
  const tangent = points.map((_, i) => {
    if (i === 0) return slope[0];
    if (i === n - 1) return slope[n - 2];
    const a = slope[i - 1];
    const b = slope[i];
    return a * b <= 0 ? 0 : (3 * (dx[i - 1] + dx[i])) / ((2 * dx[i] + dx[i - 1]) / a + (dx[i] + 2 * dx[i - 1]) / b);
  });
  const round = (v: number) => Math.round(v * 100) / 100;
  let d = `M${x0},${y0}`;
  for (let i = 0; i < n - 1; i++) {
    const [xa, ya] = points[i];
    const [xb, yb] = points[i + 1];
    const h = dx[i] / 3;
    d += ` C${round(xa + h)},${round(ya + tangent[i] * h)} ${round(xb - h)},${round(yb - tangent[i + 1] * h)} ${xb},${yb}`;
  }
  return d;
}

/** Every [n]th label of [count], so labels about [labelWidth] wide do not overlap across [width]. */
export function labelStride(count: number, width: number, labelWidth: number): number {
  if (count <= 1 || width <= 0) return 1;
  return Math.max(1, Math.ceil((count * labelWidth) / width));
}
