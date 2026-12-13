// A running plugin's frame document. The window builds it (the SDK and the plugin's
// scripts, renderer/plugins/_lib/sdk.ts) and stages it here; the frame loads
// it from `cs-file://plugin/<id>/<n>.html` (main/localFiles.ts), which answers
// with the frame's own policy. A srcdoc frame would inherit the window's
// policy instead, and that refuses inline scripts: in a release no plugin would
// run.
import { LOCAL_SCHEME } from "../../shared/fileMode.ts";
import { CANVAS_HOST } from "../../shared/canvas.ts";
import { PLUGIN_ID } from "../../shared/plugins.ts";

export const PLUGIN_HOST = "plugin";

/** The frame's own policy: its inline scripts, nothing fetched, an opaque origin. */
export const PLUGIN_POLICY = "default-src 'none'; script-src 'unsafe-inline'; sandbox allow-scripts";

/** Larger than any plugin's scripts need, smaller than anything that would hurt to hold. */
const MAX_DOCUMENT = 16 * 1024 * 1024;

const isId = (id: unknown): id is string => typeof id === "string" && id.length <= 40 && PLUGIN_ID.test(id);

/** Each plugin's latest document and the number its address carries, so an older address finds nothing. */
const staged = new Map<string, { n: number; html: string }>();
let last = 0;

/** Holds [html] as [id]'s document and gives the address its frame loads; null when either is not one. */
export function stagePluginDocument(id: unknown, html: unknown): string | null {
  if (!isId(id) || typeof html !== "string" || html.length > MAX_DOCUMENT) return null;
  last += 1;
  staged.set(id, { n: last, html });
  return `${LOCAL_SCHEME}://${PLUGIN_HOST}/${id}/${last}.html`;
}

export const CHART_HOST = "chart";

/**
 * The chart frame's policy: its inline scripts and styles (Apache ECharts and
 * the page that runs it) and images it draws itself, nothing fetched, an
 * opaque origin. A chart's option comes in as a message, and an ECharts
 * tooltip's HTML stays in here, out of the window's reach.
 */
export const CHART_POLICY = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; sandbox allow-scripts";

/** The one chart document every EChart frame loads (renderer/plugins/_lib/echartsFrame.ts), and its number. */
let chart: { n: number; html: string } | null = null;

/** Holds the chart document and gives its address; null when it is not one. */
export function stageChartDocument(html: unknown): string | null {
  if (typeof html !== "string" || html.length > MAX_DOCUMENT) return null;
  last += 1;
  chart = { n: last, html };
  return `${LOCAL_SCHEME}://${CHART_HOST}/${last}.html`;
}

/** The chart document at a `cs-file://chart/<n>.html` path, when it is the one staged last. */
export function stagedChartDocument(pathname: string): string | null {
  const match = /^\/(\d+)\.html$/.exec(pathname);
  return match && chart && chart.n === Number(match[1]) ? chart.html : null;
}

// --- Canvas group ---

/** The most canvas documents held at once; the oldest goes first. A frame already loaded keeps drawing. */
const MAX_CANVAS_DOCUMENTS = 64;
/** A canvas document: its bridge and the plugin's HTML, which the renderer caps far below this. */
const MAX_CANVAS_DOCUMENT = 512 * 1024;

/** Each Canvas frame's document, by the number its address carries, oldest first. */
const canvases = new Map<number, string>();

/** Holds [html] as a Canvas frame's document and gives the address its frame loads; null when it is not one. */
export function stageCanvasDocument(html: unknown): string | null {
  if (typeof html !== "string" || html.length > MAX_CANVAS_DOCUMENT) return null;
  last += 1;
  canvases.set(last, html);
  while (canvases.size > MAX_CANVAS_DOCUMENTS) canvases.delete(canvases.keys().next().value!);
  return `${LOCAL_SCHEME}://${CANVAS_HOST}/${last}.html`;
}

/** The canvas document at a `cs-file://canvas/<n>.html` path, while it is held. */
export function stagedCanvasDocument(pathname: string): string | null {
  const match = /^\/(\d+)\.html$/.exec(pathname);
  return (match && canvases.get(Number(match[1]))) ?? null;
}

/** The document at a `cs-file://plugin/...` path, when it is the one staged last for its plugin. */
export function stagedPluginDocument(pathname: string): string | null {
  const match = /^\/([^/]+)\/(\d+)\.html$/.exec(pathname);
  if (!match || !isId(match[1])) return null;
  const held = staged.get(match[1]);
  return held && held.n === Number(match[2]) ? held.html : null;
}
