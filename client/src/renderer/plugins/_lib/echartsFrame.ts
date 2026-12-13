// The EChart component's frame: Apache ECharts in a sandboxed page of its
// own, one document for every chart (staged once with the main process and
// served on cs-file://chart/, main/plugins/documents.ts). A chart's
// option goes in as a message with the deck's colours as an ECharts theme;
// the page answers "ready", "drawn" or "error". An option is any ECharts
// option an agent or a plugin wrote, HTML tooltips and all, which is why it
// draws in there and never in the window.

/** What the page posts back to the window. */
export type ChartFrameEvent = { type: "cs-echart"; event: "ready" } | { type: "cs-echart"; event: "drawn" } | { type: "cs-echart"; event: "error"; message: string };

/** The page's own script: draws each option it is sent, follows its size, and says how it went. */
const PAGE_SCRIPT = `(() => {
  const el = document.getElementById("chart");
  const post = (m) => parent.postMessage(Object.assign({ type: "cs-echart" }, m), "*");
  const still = matchMedia("(prefers-reduced-motion: reduce)");
  let chart = null;
  let themed = null;
  function draw(m) {
    const key = JSON.stringify(m.theme || {});
    if (!chart || key !== themed) {
      if (chart) chart.dispose();
      echarts.registerTheme("cs", m.theme || {});
      chart = echarts.init(el, "cs");
      themed = key;
    }
    const option = m.option;
    if (still.matches) option.animation = false;
    chart.setOption(option, true);
    post({ event: "drawn" });
  }
  addEventListener("message", (e) => {
    if (e.source !== parent || !e.data || e.data.type !== "cs-echart" || !e.data.option) return;
    try { draw(e.data); } catch (err) { post({ event: "error", message: String((err && err.message) || err) }); }
  });
  new ResizeObserver(() => chart && chart.resize()).observe(el);
  addEventListener("error", (e) => post({ event: "error", message: String(e.message || "error") }));
  post({ event: "ready" });
})();`;

/** A script's text made safe inside an inline `<script>`: no early close tag. */
const inline = (source: string) => source.replace(/<\/(script)/gi, "<\\/$1");

/** The chart page around [echarts], the library's own minified source. */
export function chartDocument(echarts: string): string {
  return [
    '<!doctype html><html><head><meta charset="utf-8">',
    "<style>html,body,#chart{margin:0;width:100%;height:100%;overflow:hidden;background:transparent}</style>",
    '</head><body><div id="chart"></div>',
    `<script>${inline(echarts)}\n</script>`,
    `<script>${inline(PAGE_SCRIPT)}</script>`,
    "</body></html>",
  ].join("");
}

let staged: Promise<string | null> | null = null;

/** The chart document's address, staged on the first chart; null where no main process holds it (Storybook). */
export function chartFrameUrl(): Promise<string | null> {
  staged ??= import("echarts/dist/echarts.min.js?raw").then((m) => window.commandslate.stageChartDocument(chartDocument(m.default)));
  // A refusal or a failure is not kept, so a later chart tries again.
  void staged.then(
    (url) => url === null && (staged = null),
    () => (staged = null),
  );
  return staged;
}

const record = (v: unknown): Record<string, unknown> | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null);

/**
 * [option] as plain JSON, with [rows] (when a list) as its dataset's source:
 * the first dataset's when it lists several, the one it has, or a new one.
 */
export function withData(option: unknown, rows: unknown): Record<string, unknown> {
  const out = record(JSON.parse(JSON.stringify(record(option) ?? {}))) ?? {};
  if (!Array.isArray(rows)) return out;
  const source = JSON.parse(JSON.stringify(rows)) as unknown[];
  if (Array.isArray(out.dataset) && record(out.dataset[0])) out.dataset = [{ ...record(out.dataset[0]), source }, ...out.dataset.slice(1)];
  else out.dataset = { ...(record(out.dataset) ?? {}), source };
  return out;
}

/** The keys of an option the app's look owns: the palette, the font and the canvas. An option's own are dropped. */
const LOOK_KEYS = ["color", "backgroundColor", "darkMode", "textStyle"] as const;

/**
 * [option] with the app's look kept: its own palette, background, dark mode
 * and global text style dropped, so a chart is always in the deck's inks
 * and type. A series' or an item's own colour (a red for failures, say)
 * stays.
 */
export function inDeckLook(option: Record<string, unknown>): Record<string, unknown> {
  const out = { ...option };
  for (const key of LOOK_KEYS) delete out[key];
  return out;
}

const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : v === undefined || v === null ? [] : [v]);

/** The type of the [index]th axis in an option's xAxis or yAxis, as ECharts defaults it. */
function axisType(axes: unknown, index: unknown, fallback: string): string {
  const axis = record(list(axes)[typeof index === "number" ? index : 0]);
  return typeof axis?.type === "string" ? axis.type : fallback;
}

/** Series kinds read along an axis, whose tooltip lists every series at the pointer's x. */
const AXIS_KINDS = new Set(["line", "bar", "candlestick", "boxplot"]);
/** Series kinds whose legend names their items, not the series. */
const ITEM_KINDS = new Set(["pie", "funnel"]);

/**
 * [option] with the marks the theme cannot set, since they depend on the
 * option: a bar's data end rounded (4px) and its baseline end square, in
 * its own orientation, and only on the outer segment of a stack, whose
 * segments part with a 2px gap in [ground]; an area as a 10% wash of its
 * line; a legend only for two or more series (and one added for them); a
 * tooltip when the option has none. Whatever the option sets itself stays.
 */
export function withDeckMarks(option: Record<string, unknown>, ground: string): Record<string, unknown> {
  const out = { ...option };
  const series = list(option.series).map((s) => record(s));
  if (!series.length || series.some((s) => !s)) return out;
  const kinds = series.map((s) => String(s!.type ?? ""));

  // The last series of each stack carries its rounded end.
  const stackSize = new Map<string, number>();
  const lastOfStack = new Map<string, number>();
  series.forEach((s, i) => {
    if (kinds[i] !== "bar" || typeof s!.stack !== "string") return;
    const key = `${String(s!.xAxisIndex ?? 0)}/${String(s!.yAxisIndex ?? 0)}/${s!.stack}`;
    stackSize.set(key, (stackSize.get(key) ?? 0) + 1);
    lastOfStack.set(key, i);
  });

  out.series = series.map((given, i) => {
    const s = { ...given! };
    const style = record(s.itemStyle) ?? {};
    if (kinds[i] === "bar" && s.coordinateSystem !== "polar") {
      const horizontal = axisType(option.yAxis, s.yAxisIndex, "value") === "category" && axisType(option.xAxis, s.xAxisIndex, "category") !== "category";
      const key = typeof s.stack === "string" ? `${String(s.xAxisIndex ?? 0)}/${String(s.yAxisIndex ?? 0)}/${s.stack}` : null;
      const stacked = key !== null && (stackSize.get(key) ?? 0) > 1;
      const outer = !stacked || lastOfStack.get(key!) === i;
      const next = { ...style };
      if (next.borderRadius === undefined) next.borderRadius = outer ? (horizontal ? [0, 4, 4, 0] : [4, 4, 0, 0]) : 0;
      if (stacked && next.borderWidth === undefined) Object.assign(next, { borderColor: ground, borderWidth: 1 });
      s.itemStyle = next;
    }
    if (kinds[i] === "line" && s.areaStyle !== undefined && s.areaStyle !== null) {
      const area = record(s.areaStyle) ?? {};
      if (area.opacity === undefined) s.areaStyle = { ...area, opacity: 0.1 };
    }
    // The legend key mirrors the mark: a line for a line, a block for the rest.
    if (kinds[i] !== "line" && s.legendIcon === undefined) s.legendIcon = "roundRect";
    return s;
  });

  if (out.tooltip === undefined) {
    const along = kinds.some((k) => AXIS_KINDS.has(k));
    out.tooltip = along ? { trigger: "axis", axisPointer: { type: kinds.includes("line") ? "line" : "shadow" } } : { trigger: "item" };
  }

  const named = kinds.filter((k) => !ITEM_KINDS.has(k)).length;
  const byItem = kinds.some((k) => ITEM_KINDS.has(k));
  if (out.legend === undefined) {
    if (named >= 2 && !byItem) out.legend = {};
  } else if (named < 2 && !byItem) {
    const hide = (l: unknown) => (record(l) && record(l)!.show === undefined ? { ...record(l), show: false } : l);
    out.legend = Array.isArray(out.legend) ? out.legend.map(hide) : hide(out.legend);
  }
  return out;
}

/** The colours an ECharts theme takes from the deck, as CSS colours ECharts reads. */
export type DeckInks = {
  series: string[];
  text: string;
  muted: string;
  /** Axis labels and the quietest text. */
  faint: string;
  line: string;
  surface: string;
  /** A slider's track and a gauge's. */
  wash: string;
  /** A magnitude's one-hue ramp, from near the surface to strong. */
  ramp: string[];
  /** What the chart sits on: the gaps between heatmap cells and treemap tiles are drawn in it. */
  ground: string;
  font: string;
};

/**
 * An ECharts theme in the deck's inks and a quiet style: series in the chart
 * hues in their fixed order; no axis lines or ticks, solid hairline
 * gridlines; bars at most 24px thick; 2px lines without dots until hovered,
 * and dots and markers ringed in what the chart sits on; gapped pie and
 * donut slices; a floating tooltip card; a heatmap ramp in one hue; easing
 * that settles. What depends on the option itself (a bar's rounded end, a
 * stack's gaps, the tooltip) is [withDeckMarks]'.
 */
export function chartTheme(inks: DeckInks): Record<string, unknown> {
  const label = { color: inks.faint, fontSize: 11 };
  const quiet = {
    axisLine: { show: false, lineStyle: { color: inks.line } },
    axisTick: { show: false },
    axisLabel: { ...label, margin: 10 },
    splitLine: { lineStyle: { color: inks.line, width: 1, type: "solid" } },
    nameTextStyle: { ...label, fontWeight: 500 },
  };
  const ring = { borderColor: inks.ground, borderWidth: 2 };
  // A category axis keeps its baseline, as a quiet rule under the bars.
  const category = { ...quiet, axisLine: { show: true, lineStyle: { color: inks.line } }, splitLine: { show: false } };
  return {
    color: inks.series,
    backgroundColor: "transparent",
    textStyle: { color: inks.muted, fontFamily: inks.font, fontSize: 12 },
    animationDuration: 600,
    animationEasing: "cubicOut",
    animationDurationUpdate: 400,
    animationEasingUpdate: "cubicOut",
    grid: { left: 8, right: 16, top: 36, bottom: 8, containLabel: true },
    title: { left: 0, top: 0, textStyle: { color: inks.text, fontSize: 13, fontWeight: 600 }, subtextStyle: { color: inks.muted, fontSize: 12 } },
    // At the start, as the app's own charts have it (ECharts' default left: "center" outranks a right).
    legend: { top: 0, left: 0, itemWidth: 12, itemHeight: 8, itemGap: 16, textStyle: { color: inks.muted, fontSize: 12 }, inactiveColor: inks.line },
    tooltip: {
      backgroundColor: inks.surface,
      borderColor: inks.line,
      borderWidth: 1,
      padding: [8, 12],
      textStyle: { color: inks.text, fontSize: 12 },
      extraCssText: "border-radius: 8px; box-shadow: 0 8px 24px rgba(0, 0, 0, 0.18);",
      // The crosshair is a solid hairline; a bar's band is a faint wash.
      axisPointer: {
        type: "line",
        lineStyle: { color: inks.muted, width: 1, type: "solid" },
        crossStyle: { color: inks.muted, width: 1, type: "solid" },
        shadowStyle: { color: inks.wash, opacity: 0.5 },
        label: { backgroundColor: inks.surface, color: inks.text, borderColor: inks.line, borderWidth: 1 },
      },
    },
    axisPointer: { lineStyle: { color: inks.muted, type: "solid" }, label: { backgroundColor: inks.surface, color: inks.text } },
    categoryAxis: category,
    valueAxis: quiet,
    logAxis: quiet,
    timeAxis: quiet,
    radar: { axisName: { color: inks.muted }, axisLine: { lineStyle: { color: inks.line } }, splitLine: { lineStyle: { color: inks.line } }, splitArea: { show: false } },
    // A bar's rounded data end and a stack's gaps follow its orientation: withDeckMarks.
    bar: { barMaxWidth: 24, barGap: "16%", emphasis: { focus: "series" } },
    // Smoothed without overshoot, so a curve never shows a value the data has not got.
    line: { smooth: 0.25, smoothMonotone: "x", symbol: "circle", symbolSize: 8, showSymbol: false, itemStyle: ring, lineStyle: { width: 2, cap: "round", join: "round" }, emphasis: { focus: "series" } },
    // A 2px ring around an 8px dot, so dots stay apart where they overlap.
    scatter: { symbolSize: 12, itemStyle: ring, emphasis: { scale: 1.25 } },
    effectScatter: { symbolSize: 12, itemStyle: ring },
    pie: { padAngle: 2, itemStyle: { borderRadius: 4 }, label: { color: inks.muted }, labelLine: { lineStyle: { color: inks.line } } },
    // A see-through border draws no gap, so the gaps are drawn in what the chart sits on.
    heatmap: { itemStyle: { borderRadius: 3, borderColor: inks.ground, borderWidth: 2 } },
    gauge: {
      axisLine: { lineStyle: { color: [[1, inks.wash]], width: 10 } },
      progress: { show: true, roundCap: true, width: 10 },
      axisTick: { show: false },
      splitLine: { show: false },
      axisLabel: label,
      pointer: { show: false },
      anchor: { show: false },
      detail: { color: inks.text, fontSize: 24, fontWeight: 600 },
      title: { color: inks.muted },
    },
    funnel: { gap: 2, itemStyle: { borderWidth: 0 }, label: { color: inks.text } },
    treemap: { itemStyle: { borderColor: inks.ground, borderWidth: 2, gapWidth: 2, borderRadius: 4 }, breadcrumb: { show: false } },
    sunburst: { itemStyle: { borderColor: inks.ground, borderWidth: 2, borderRadius: 4 } },
    sankey: { lineStyle: { color: "gradient", opacity: 0.25 }, itemStyle: { borderWidth: 0 }, label: { color: inks.muted } },
    graph: { lineStyle: { color: inks.line, width: 1 }, label: { color: inks.muted } },
    candlestick: { itemStyle: { color: inks.series[1], color0: inks.series[3], borderColor: inks.series[1], borderColor0: inks.series[3] } },
    boxplot: { itemStyle: { borderWidth: 1.5 } },
    visualMap: { textStyle: { color: inks.muted }, itemWidth: 12, itemHeight: 120, inRange: { color: inks.ramp } },
    dataZoom: {
      borderColor: "transparent",
      backgroundColor: inks.wash,
      fillerColor: "rgba(128, 128, 128, 0.12)",
      dataBackground: { lineStyle: { color: inks.line }, areaStyle: { color: inks.line, opacity: 0.3 } },
      handleStyle: { color: inks.surface, borderColor: inks.muted },
      moveHandleStyle: { color: inks.line },
      textStyle: { color: inks.faint },
      height: 20,
    },
    calendar: { itemStyle: { color: "transparent", borderColor: inks.line }, splitLine: { show: false }, dayLabel: { color: inks.faint }, monthLabel: { color: inks.muted }, yearLabel: { show: false } },
  };
}

/** A computed colour with nothing to show: unset, or fully see-through. */
const clear = (color: string) => !color || color === "transparent" || /^rgba\(.*,\s*0\)$/.test(color);

/**
 * The deck's inks as the document has them now, each resolved to rgb() through
 * a probe so ECharts can read it. The ground is the first solid background
 * behind [from] (the chart's frame), or the app's own.
 */
export function deckInks(from?: Element | null): DeckInks {
  const probe = document.createElement("span");
  probe.style.display = "none";
  document.body.appendChild(probe);
  const ink = (token: string) => {
    probe.style.color = `var(${token})`;
    return getComputedStyle(probe).color;
  };
  const ground = () => {
    for (let el = from?.parentElement ?? null; el; el = el.parentElement) {
      const color = getComputedStyle(el).backgroundColor;
      if (!clear(color)) return color;
    }
    return ink("--cs-bg");
  };
  try {
    return {
      series: [1, 2, 3, 4, 5, 6, 7, 8].map((i) => ink(`--cs-chart-${i}`)),
      text: ink("--cs-text-primary"),
      muted: ink("--cs-text-secondary"),
      faint: ink("--cs-text-tertiary"),
      line: ink("--cs-border"),
      surface: ink("--cs-surface-overlay"),
      wash: ink("--cs-surface-raised"),
      ramp: [ink("--cs-chart-ramp-low"), ink("--cs-chart-1"), ink("--cs-chart-ramp-high")],
      ground: ground(),
      font: getComputedStyle(document.body).fontFamily,
    };
  } finally {
    probe.remove();
  }
}
