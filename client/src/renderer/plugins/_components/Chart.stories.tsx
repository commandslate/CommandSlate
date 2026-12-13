import type { Meta, StoryObj } from "@storybook/react-vite";

import { PluginSurface } from "../../../../.storybook/samples/plugins.tsx";

const DAYS = [
  { day: "Mon", ok: 5, failed: 0, p50: 182, p95: 410 },
  { day: "Tue", ok: 4, failed: 1, p50: 176, p95: 455 },
  { day: "Wed", ok: 6, failed: 0, p50: 190, p95: 398 },
  { day: "Thu", ok: 2, failed: 1, p50: 204, p95: 520 },
  { day: "Fri", ok: 2, failed: 0, p50: 171, p95: 376 },
  { day: "Sat", ok: 1, failed: 0, p50: 160, p95: 340 },
  { day: "Sun", ok: 0, failed: 0, p50: 158, p95: 331 },
];
const SERVICES = [
  { name: "api", deploys: 11 },
  { name: "web", deploys: 7 },
  { name: "worker", deploys: 3 },
  { name: "docs", deploys: 2 },
];

const one = (chart: Record<string, unknown>, data: Record<string, unknown> = { days: DAYS, services: SERVICES }) => ({
  components: [{ id: "root", component: "Chart", ...chart }],
  dataModel: data,
});

/**
 * The deck catalog's Chart: bar, line, area, pie and donut charts in the
 * app's own inks, each series in the next --cs-chart hue. Hover a mark for
 * its values; Table shows the numbers. Edit `components` and `dataModel` in
 * Controls to try one.
 */
const meta = {
  title: "Plugins/Chart",
  component: PluginSurface,
  args: one({ type: "bar", title: "Deploys per day", data: { "@path": "/days" }, x: "day", series: [{ key: "ok", label: "Succeeded" }, { key: "failed", label: "Failed" }], stacked: true }),
  argTypes: {
    components: { control: "object", description: "The A2UI v1.0 component list; exactly one has the id root." },
    dataModel: { control: "object", description: "What bindings such as {\"@path\": \"/days\"} read." },
  },
  decorators: [(Story) => <div style={{ width: 560 }}>{Story()}</div>],
  parameters: { layout: "centered" },
} satisfies Meta<typeof PluginSurface>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Stacked bars: two series, a legend, the round end on the top segment. */
export const StackedBar: Story = {};

/** Grouped bars, one per series, 2px apart. */
export const GroupedBar: Story = {
  args: one({ type: "bar", title: "Latency (ms)", data: { "@path": "/days" }, x: "day", series: [{ key: "p50", label: "p50" }, { key: "p95", label: "p95" }], unit: "ms" }),
};

/** Two lines over time; hovering shows a crosshair and both values. */
export const Line: Story = {
  args: one({ type: "line", title: "Latency (ms)", data: { "@path": "/days" }, x: "day", series: [{ key: "p50", label: "p50" }, { key: "p95", label: "p95" }], unit: "ms" }),
};

/** One area series: no legend, the title names it. */
export const Area: Story = {
  args: one({ type: "area", title: "p95 latency", data: { "@path": "/days" }, x: "day", series: [{ key: "p95", label: "p95" }], unit: "ms" }),
};

export const Pie: Story = {
  args: one({ type: "pie", title: "Deploys by service", data: { "@path": "/services" }, x: "name", series: [{ key: "deploys", label: "Deploys" }] }),
};

/** A donut holds the total, or the hovered slice's value, in its middle. */
export const Donut: Story = {
  args: one({ type: "donut", title: "Deploys by service", data: { "@path": "/services" }, x: "name", series: [{ key: "deploys", label: "Deploys" }] }),
};

/** Rows that are not a list, or hold no numbers, say so. */
export const NoData: Story = {
  args: one({ type: "line", title: "Latency", data: { "@path": "/days" }, x: "day", series: [{ key: "p95" }] }, { days: "pending" }),
};

/** A report as the plugin guide shows agents: a heading, Stats, then charts side by side. */
export const Report: Story = {
  args: {
    components: [
      { id: "root", component: "Column", children: ["heading", "stats", "charts"] },
      { id: "heading", component: "Text", text: "## Deploys this week" },
      { id: "stats", component: "Row", children: ["total", "failed"] },
      { id: "total", component: "Stat", label: "Deploys", value: "21", weight: 1 },
      { id: "failed", component: "Stat", label: "Failed", value: "2", tone: "danger", weight: 1 },
      { id: "charts", component: "Row", children: ["by_day", "by_service"] },
      { id: "by_day", component: "Chart", type: "bar", title: "Per day", data: { "@path": "/days" }, x: "day", series: [{ key: "ok", label: "Succeeded" }, { key: "failed", label: "Failed" }], stacked: true, weight: 3 },
      { id: "by_service", component: "Chart", type: "donut", title: "By service", data: { "@path": "/services" }, x: "name", series: [{ key: "deploys" }], weight: 2 },
    ],
    dataModel: { days: DAYS, services: SERVICES },
  },
};
