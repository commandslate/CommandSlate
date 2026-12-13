// A menu item's icon (a lucide element, or any element that renders an
// <svg>) as the small PNG a native menu row shows: rendered to markup, its
// colour forced to black (the main process makes it a template image, which
// macOS tints for light, dark and the highlighted row, so only the alpha
// counts), and rasterised at 16pt @2x. Every Settings > Icons pack works: the
// markup is rendered in the pack in use, Lucide's as paths and Material's and
// Phosphor's as font glyphs drawn with the page's fonts. Each icon is drawn
// once per pack; repeat opens read the cache.
import { cloneElement, isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { MENU_ICON_PIXELS } from "../../shared/bridge.ts";

/** The PNG data URL for each icon's markup: a promise while it is drawn, null when it could not be. */
const cache = new Map<string, Promise<string | null>>();

/**
 * [icon]'s markup as a standalone black SVG drawn at [MENU_ICON_PIXELS], or
 * null when it renders no <svg>.
 */
export function iconMarkup(icon: ReactNode): string | null {
  if (!isValidElement(icon)) return null;
  let markup: string;
  try {
    // `size` and `color` are lucide's, so a component's; a bare <svg>, and anything else, is fixed up below.
    const sized = typeof icon.type === "string" ? icon : cloneElement(icon as ReactElement<{ size?: number; color?: string }>, { size: MENU_ICON_PIXELS, color: "#000" });
    markup = renderToStaticMarkup(sized).trim();
  } catch {
    return null;
  }
  if (!markup.startsWith("<svg")) return null;
  const open = markup.slice(0, markup.indexOf(">") + 1);
  let root = open.replace(/\s(width|height)="[^"]*"/g, "");
  if (!/\sxmlns=/.test(root)) root = root.replace("<svg", '<svg xmlns="http://www.w3.org/2000/svg"');
  root = root.replace("<svg", `<svg width="${MENU_ICON_PIXELS}" height="${MENU_ICON_PIXELS}"`);
  return (root + markup.slice(open.length)).replace(/currentColor/g, "#000");
}

/** A font glyph in an icon (the Material and Phosphor packs, `icons/lucidePacked.tsx`), in the SVG's viewBox units. */
export type Glyph = { text: string; x: number; y: number; size: number; family: string; anchor: CanvasTextAlign };

/**
 * [markup] split into the SVG without its font glyphs, the glyphs, and the
 * viewBox's width. An SVG drawn as an image cannot reach the page's fonts,
 * so the glyphs are drawn onto the canvas apart, where they can.
 */
export function splitGlyphs(markup: string): { svg: string; glyphs: Glyph[]; width: number } {
  const doc = new DOMParser().parseFromString(markup, "image/svg+xml");
  const root = doc.documentElement;
  const width = Number((root.getAttribute("viewBox") ?? "").trim().split(/[\s,]+/)[2]) || 24;
  const glyphs: Glyph[] = [];
  for (const text of [...root.getElementsByTagName("text")]) {
    const style = text.getAttribute("style") ?? "";
    const family = (text.getAttribute("font-family") ?? /font-family:\s*([^;]+)/.exec(style)?.[1] ?? "").trim().replace(/^["']|["']$/g, "");
    const anchor = text.getAttribute("text-anchor");
    if (family && text.textContent) {
      glyphs.push({
        text: text.textContent,
        x: Number(text.getAttribute("x")) || 0,
        y: Number(text.getAttribute("y")) || 0,
        size: Number(text.getAttribute("font-size")) || width,
        family,
        anchor: anchor === "middle" ? "center" : anchor === "end" ? "end" : "start",
      });
    }
    text.remove();
  }
  return { svg: new XMLSerializer().serializeToString(root), glyphs, width };
}

/** Draws [markup] onto a canvas, font glyphs over the art, and reads it back as a PNG data URL. */
async function rasterise(markup: string): Promise<string | null> {
  const { svg, glyphs, width } = splitGlyphs(markup);
  const canvas = document.createElement("canvas");
  canvas.width = MENU_ICON_PIXELS;
  canvas.height = MENU_ICON_PIXELS;
  const context = canvas.getContext("2d");
  if (!context) return null;
  const image = new Image(MENU_ICON_PIXELS, MENU_ICON_PIXELS);
  image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  await Promise.all([image.decode(), ...glyphs.map((glyph) => document.fonts.load(`${glyph.size}px "${glyph.family}"`, glyph.text))]);
  context.drawImage(image, 0, 0, MENU_ICON_PIXELS, MENU_ICON_PIXELS);
  context.scale(MENU_ICON_PIXELS / width, MENU_ICON_PIXELS / width);
  context.fillStyle = "#000";
  context.textBaseline = "alphabetic";
  for (const glyph of glyphs) {
    context.font = `${glyph.size}px "${glyph.family}"`;
    context.textAlign = glyph.anchor;
    context.fillText(glyph.text, glyph.x, glyph.y);
  }
  const url = canvas.toDataURL("image/png");
  return url.startsWith("data:image/png;base64,") ? url : null;
}

/** [icon] as a native menu row's PNG data URL; null for no icon, or one that cannot be drawn. Cached per icon. */
export function menuIconPng(icon: ReactNode, draw: (markup: string) => Promise<string | null> = rasterise): Promise<string | null> {
  const markup = iconMarkup(icon);
  if (markup === null) return Promise.resolve(null);
  let png = cache.get(markup);
  if (!png) {
    png = draw(markup).catch(() => null);
    cache.set(markup, png);
  }
  return png;
}

/** Forgets every drawn icon; for tests. */
export function clearMenuIconCache(): void {
  cache.clear();
}
