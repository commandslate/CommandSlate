// A Mermaid diagram (`.mmd`) drawn from its source for the chat's shown-file
// card (chat/_components/ShownFileCard.tsx). Mermaid is its own
// chunk, fetched on the first diagram, so a window that shows none never
// parses it. The drawing is themed from the deck's `--cs-*` tokens and shown
// as a picture (an SVG data URL in an <img>): nothing in it runs or reaches
// the page, on top of Mermaid's own `strict` level.
import { useEffect, useState } from "react";

import { useDeck } from "../../lib/theme.ts";

type Mermaid = (typeof import("mermaid"))["default"];

/** A diagram drawn, or why it was not. */
export type MermaidResult = { svg: string } | { error: string };

let loading: Promise<Mermaid> | null = null;
const loadMermaid = (): Promise<Mermaid> =>
  (loading ??= import("mermaid").then(
    (m) => m.default,
    (error: unknown) => {
      loading = null;
      throw error;
    },
  ));

/** Mermaid's config is global: one draw at a time, so each runs under its own theme. */
let queue: Promise<unknown> = Promise.resolve();
let drawn = 0;

/** A token's colour as `#rrggbb`, whatever form the theme wrote it in; Mermaid's colour maths reads only plain ones. */
function tokenColour(css: CSSStyleDeclaration, name: string, paint: CanvasRenderingContext2D | null): string {
  const value = css.getPropertyValue(`--cs-${name}`).trim();
  if (!value || !paint) return value;
  paint.clearRect(0, 0, 1, 1);
  paint.fillStyle = "#000";
  paint.fillStyle = value;
  paint.fillRect(0, 0, 1, 1);
  const [r, g, b, a] = paint.getImageData(0, 0, 1, 1).data;
  if (!a) return value;
  return `#${[r, g, b].map((c) => c!.toString(16).padStart(2, "0")).join("")}`;
}

/** Mermaid's `base` theme on the deck in force. */
function themeVariables(dark: boolean): Record<string, string | boolean> {
  const css = getComputedStyle(document.documentElement);
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 1;
  const paint = canvas.getContext("2d", { willReadFrequently: true });
  const c = (name: string) => tokenColour(css, name, paint);
  const text = c("text-primary");
  const line = c("text-secondary");
  const border = c("border-strong");
  const surface = c("surface-raised");
  const bg = c("bg");
  // A token the deck leaves unset is left to Mermaid, which refuses an empty colour.
  const vars: Record<string, string | boolean> = {
    darkMode: dark,
    background: bg,
    fontFamily: getComputedStyle(document.body).fontFamily,
    fontSize: "14px",
    primaryColor: surface,
    primaryTextColor: text,
    primaryBorderColor: c("accent"),
    secondaryColor: c("bg-alt"),
    secondaryTextColor: text,
    secondaryBorderColor: border,
    tertiaryColor: c("surface"),
    tertiaryTextColor: text,
    tertiaryBorderColor: border,
    lineColor: line,
    textColor: text,
    mainBkg: surface,
    nodeBorder: c("accent"),
    clusterBkg: c("bg-alt"),
    clusterBorder: border,
    titleColor: text,
    edgeLabelBackground: bg,
    actorBkg: surface,
    actorBorder: c("accent"),
    actorTextColor: text,
    actorLineColor: line,
    signalColor: line,
    signalTextColor: text,
    labelBoxBkgColor: surface,
    labelBoxBorderColor: border,
    labelTextColor: text,
    loopTextColor: text,
    noteBkgColor: c("warning-subtle"),
    noteTextColor: text,
    noteBorderColor: c("warning-fill"),
    activationBkgColor: c("bg-alt"),
    activationBorderColor: border,
    errorBkgColor: c("danger-subtle"),
    errorTextColor: c("danger-text"),
  };
  return Object.fromEntries(Object.entries(vars).filter(([, v]) => v !== ""));
}

/** Draws [source] under the deck in force. */
function draw(source: string, dark: boolean): Promise<MermaidResult> {
  const run = queue.then(async (): Promise<MermaidResult> => {
    const mermaid = await loadMermaid();
    mermaid.initialize({
      startOnLoad: false,
      securityLevel: "strict",
      suppressErrorRendering: true,
      // Text as SVG text, not HTML in a foreignObject: it draws inside an <img> and in a saved .svg anywhere.
      htmlLabels: false,
      theme: "base",
      themeVariables: themeVariables(dark),
    });
    try {
      const { svg } = await mermaid.render(`cs-mermaid-${++drawn}`, source);
      return { svg: sizedSvg(svg) };
    } catch (error) {
      return { error: error instanceof Error ? error.message : String(error) };
    }
  });
  queue = run.catch(() => {});
  return run;
}

/** [source] drawn, null while it draws or when there is none; redrawn when the theme changes. */
export function useMermaid(source: string | null): MermaidResult | null {
  const deck = useDeck();
  const [result, setResult] = useState<{ for: string; result: MermaidResult } | null>(null);
  const key = source === null ? null : `${deck.theme}|${deck.dark}|${deck.vision}|${source}`;
  useEffect(() => {
    if (source === null || key === null) return;
    let live = true;
    draw(source, deck.dark).then(
      (r) => live && setResult({ for: key, result: r }),
      (error: unknown) => live && setResult({ for: key, result: { error: error instanceof Error ? error.message : String(error) } }),
    );
    return () => {
      live = false;
    };
    // [key] holds the source and the deck.
  }, [key]);
  // A redraw for a new theme keeps the last drawing up until it lands.
  if (source === null || !result) return null;
  return result.result;
}

/**
 * [svg] at its drawn size. Mermaid writes `width="100%"` and a max-width
 * style, which give a picture no size of its own; the viewBox's does.
 */
export function sizedSvg(svg: string): string {
  const open = /<svg\b[^>]*>/.exec(svg);
  const box = open && /viewBox="\s*[-\d.]+[\s,]+[-\d.]+[\s,]+([\d.]+)[\s,]+([\d.]+)\s*"/.exec(open[0]);
  if (!open || !box) return svg;
  const tag = open[0]
    .replace(/\s(width|height)="[^"]*"/g, "")
    .replace(/\sstyle="[^"]*"/, "")
    .replace(/^<svg\b/, `<svg width="${Math.ceil(Number(box[1]))}" height="${Math.ceil(Number(box[2]))}"`);
  return svg.slice(0, open.index) + tag + svg.slice(open.index + open[0].length);
}

/** [svg] as an address an <img> draws. */
export const svgDataUrl = (svg: string): string => `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
