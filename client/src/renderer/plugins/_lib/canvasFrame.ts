// The Canvas component's frame: a plugin's own HTML in a document of its
// own, staged with the main process and served on cs-file://canvas/<n>.html
// (main/plugins/documents.ts) under the canvas policy (shared/canvas.ts),
// which the document carries again as a meta tag. Ahead of the plugin's HTML
// go a base style in the app's type and the bridge script, which gives the
// page one global, `canvas`: `set`, `action`, `on("message" | "theme")`.
// The app's theme comes in as CSS variables, `--cs-*` as the app names
// them, and again whenever the theme changes.
import { CANVAS_META_POLICY } from "../../../shared/canvas.ts";
import { CANVAS_MESSAGE, type CanvasPost } from "./canvas.ts";

/** The bridge, the page's own script: posts what the plugin asks, and hands it what the window sends. */
const BRIDGE_SCRIPT = `(() => {
  const TYPE = ${JSON.stringify(CANVAS_MESSAGE)};
  const post = (m) => parent.postMessage(Object.assign({ type: TYPE }, m), "*");
  const json = (v) => JSON.parse(JSON.stringify(v === undefined ? null : v));
  const heard = { message: new Set(), theme: new Set() };
  let data = null, hasData = false, theme = null;
  const call = (set, v) => set.forEach((fn) => { try { fn(v); } catch (err) { setTimeout(() => { throw err; }); } });
  const canvas = Object.freeze({
    set(value) { post({ kind: "set", value: json(value) }); },
    action(name, context) { post({ kind: "action", name: String(name), context: context === undefined ? {} : json(context) }); },
    on(event, fn) {
      const set = heard[event];
      if (!set || typeof fn !== "function") throw new TypeError('canvas.on takes "message" or "theme" and a function');
      set.add(fn);
      if (event === "message" && hasData) call(new Set([fn]), data);
      if (event === "theme" && theme) call(new Set([fn]), theme);
      return () => { set.delete(fn); };
    },
    get data() { return data; },
    get theme() { return theme; },
  });
  Object.defineProperty(window, "canvas", { value: canvas, enumerable: true });
  addEventListener("message", (e) => {
    const m = e.data;
    if (e.source !== parent || !m || m.type !== TYPE) return;
    if (m.kind === "theme") {
      const root = document.documentElement;
      for (const [k, v] of Object.entries(m.vars || {})) if (/^--cs-[a-z0-9-]+$/.test(k)) root.style.setProperty(k, String(v));
      root.style.colorScheme = m.dark ? "dark" : "light";
      root.dataset.theme = m.dark ? "dark" : "light";
      theme = Object.freeze({ vars: Object.freeze({ ...m.vars }), dark: !!m.dark, reducedMotion: !!m.reducedMotion });
      call(heard.theme, theme);
    } else if (m.kind === "message") {
      data = m.data;
      hasData = true;
      call(heard.message, data);
    }
  });
  if (document.readyState === "loading") addEventListener("DOMContentLoaded", () => post({ kind: "ready" }));
  else post({ kind: "ready" });
})();`;

/** The page's base: no margin, a see-through ground, the app's type and inks, and motion held still when the operator asks. */
const BASE_STYLE = [
  "*,*::before,*::after{box-sizing:border-box}",
  "html,body{margin:0;padding:0;background:transparent;color:var(--cs-text-primary);font-family:var(--cs-font-ui,system-ui,sans-serif);font-size:var(--cs-text-base,13px);line-height:1.5}",
  ":focus-visible{outline:2px solid var(--cs-focus-ring);outline-offset:2px}",
  'input:not([type="checkbox"],[type="radio"],[type="range"],[type="color"],[type="file"],[type="button"],[type="submit"],[type="reset"]):focus-visible,textarea:focus-visible,[contenteditable]:focus-visible{outline:none}',
  "@media (prefers-reduced-motion: reduce){*,*::before,*::after{animation-duration:0.01ms!important;animation-iteration-count:1!important;transition-duration:0.01ms!important;scroll-behavior:auto!important}}",
].join("\n");

/** A script's or a style's text made safe inline: no early close tag. */
const inline = (source: string) => source.replace(/<\/(script|style)/gi, "<\\/$1");

/** The canvas document around [html], the plugin's own markup, styles and scripts. */
export function canvasDocument(html: string): string {
  return [
    "<!doctype html><html><head>",
    '<meta charset="utf-8">',
    `<meta http-equiv="Content-Security-Policy" content="${CANVAS_META_POLICY}">`,
    `<style>${inline(BASE_STYLE)}</style>`,
    `<script>${inline(BRIDGE_SCRIPT)}</script>`,
    "</head><body>",
    html,
    "</body></html>",
  ].join("");
}

/** Staged documents by the plugin's HTML, so canvases of the same HTML share one; the oldest goes past the cap. */
const staged = new Map<string, Promise<string | null>>();
const MAX_STAGED = 32;

/** The address of the canvas document for [html]; null where no main process holds it. */
export function canvasFrameUrl(html: string): Promise<string | null> {
  const held = staged.get(html);
  if (held) return held;
  const made = window.commandslate.stageCanvasDocument(canvasDocument(html));
  staged.set(html, made);
  while (staged.size > MAX_STAGED) staged.delete(staged.keys().next().value!);
  // A refusal or a failure is not kept, so a later canvas tries again.
  void made.then(
    (url) => url === null && staged.delete(html),
    () => staged.delete(html),
  );
  return made;
}

/** The colour tokens a canvas is given, each resolved to rgb(). */
const COLOR_TOKENS = [
  "text-primary", "text-secondary", "text-tertiary", "text-disabled",
  "bg", "bg-alt", "surface", "surface-raised", "surface-overlay",
  "border", "border-strong", "hover", "selected-bg", "input-bg", "focus-ring",
  "accent", "accent-solid", "accent-subtle", "accent-text", "on-accent",
  ...["danger", "warning", "success", "info"].flatMap((tone) => [`${tone}-text`, `${tone}-fill`, `${tone}-subtle`, `${tone}-on-fill`]),
  ...[1, 2, 3, 4, 5, 6, 7, 8].map((i) => `chart-${i}`), "chart-ramp-low", "chart-ramp-high",
].map((t) => `--cs-${t}`);

/** The size, spacing, radius and motion tokens a canvas is given, as the document computes them. */
const LENGTH_TOKENS = [
  ...["tiny", "micro", "small", "base", "lead", "large", "subhead", "headline", "display"].map((t) => `text-${t}`),
  ...["xs", "sm", "md", "lg", "xl", "xxl"].map((t) => `space-${t}`),
  ...["xs", "sm", "md", "lg", "xl", "xxl", "pill"].map((t) => `radius-${t}`),
  "motion-fast", "motion-normal", "motion-slow",
].map((t) => `--cs-${t}`);

/** Whether a colour reads as dark, from its rgb() channels; null when it is not rgb(). */
function isDark(rgb: string): boolean | null {
  const m = /rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)/.exec(rgb);
  if (!m) return null;
  const [r, g, b] = [m[1], m[2], m[3]].map(Number);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b < 128;
}

/** The theme as the document has it now: the tokens as CSS variables, whether it is dark, and whether motion is to be held still. */
export function canvasTheme(): Extract<CanvasPost, { kind: "theme" }> {
  const root = getComputedStyle(document.documentElement);
  const probe = document.createElement("span");
  probe.style.display = "none";
  document.body.appendChild(probe);
  const vars: Record<string, string> = {};
  try {
    for (const token of COLOR_TOKENS) {
      probe.style.color = `var(${token})`;
      vars[token] = getComputedStyle(probe).color;
    }
  } finally {
    probe.remove();
  }
  for (const token of LENGTH_TOKENS) {
    const value = root.getPropertyValue(token).trim();
    if (value) vars[token] = value;
  }
  vars["--cs-font-ui"] = getComputedStyle(document.body).fontFamily;
  return {
    type: CANVAS_MESSAGE,
    kind: "theme",
    vars,
    dark: isDark(vars["--cs-bg"]) ?? matchMedia("(prefers-color-scheme: dark)").matches,
    reducedMotion: matchMedia("(prefers-reduced-motion: reduce)").matches,
  };
}
