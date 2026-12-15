// The Browser's Sizes canvas as data: the frames (each a page at a true
// device size), the list an agent or the operator asks for, where each frame
// sits on the canvas, and the pan and zoom it is seen through. No DOM here.
import { PRESET_NAMES, parseViewport } from "../../../shared/viewport.ts";

/** At most this many pages at once: each is a live renderer. */
export const MAX_FRAMES = 6;

/** What an empty Sizes canvas opens with. */
export const DEFAULT_SIZES = ["phone", "tablet", "laptop", "desktop"] as const;

/** One page on the canvas: [size] is its name ("phone", "800x600"), [width] and [height] its CSS pixels. */
export type SizeFrame = { id: string; size: string; width: number; height: number };

/** The frames, and the number the next one added is given, so a removed frame's id is never reused. */
export type FrameList = { frames: SizeFrame[]; next: number };

const tooMany = (n: number): string => `At most ${MAX_FRAMES} sizes at once; ${n} were given.`;

/** One size as typed or asked for: a preset or WIDTHxHEIGHT. "fit" has no size of its own, so it is refused. */
export function parseSize(text: unknown): { width: number; height: number; size: string } | { error: string } {
  if (typeof text !== "string" || !text.trim()) return { error: "Each size is a preset name or WIDTHxHEIGHT, as a string." };
  const parsed = parseViewport(text, null, null);
  if ("error" in parsed) {
    // parseViewport's sentence offers "fit", which a Sizes frame cannot be; only its bounds error is kept.
    if (/^\s*\d+\s*[x×]\s*\d+\s*$/.test(text)) return parsed;
    return { error: `"${text.trim()}" is not a size. Give one of ${PRESET_NAMES.map((p) => `"${p}"`).join(", ")}, or WIDTHxHEIGHT in CSS pixels.` };
  }
  if (!parsed.viewport) return { error: '"fit" fills the Browser and has no size of its own; give a preset or WIDTHxHEIGHT.' };
  const { width, height, name } = parsed.viewport;
  return { width, height, size: name };
}

/** The frames [sizes] asks for, in order, or why not: an empty list, more than [MAX_FRAMES], or a size not known. */
export function parseSizes(sizes: unknown): { list: FrameList } | { error: string } {
  if (!Array.isArray(sizes) || sizes.length === 0) return { error: "sizes is a list of one to six sizes, each a preset name or WIDTHxHEIGHT." };
  if (sizes.length > MAX_FRAMES) return { error: tooMany(sizes.length) };
  let list: FrameList = { frames: [], next: 1 };
  for (const text of sizes) {
    const added = addFrame(list, text);
    if ("error" in added) return added;
    list = added.list;
  }
  return { list };
}

/** The list an empty canvas opens with. */
export const defaultFrames = (): FrameList => {
  const parsed = parseSizes([...DEFAULT_SIZES]);
  return "list" in parsed ? parsed.list : { frames: [], next: 1 };
};

/** [list] with a frame of [size] on the end, or why not (full, or not a size). */
export function addFrame(list: FrameList, size: unknown): { list: FrameList } | { error: string } {
  if (list.frames.length >= MAX_FRAMES) return { error: `The canvas holds at most ${MAX_FRAMES} sizes; remove one first.` };
  const parsed = parseSize(size);
  if ("error" in parsed) return parsed;
  const frame = { id: `frame-${list.next}`, ...parsed };
  return { list: { frames: [...list.frames, frame], next: list.next + 1 } };
}

/**
 * The frame an agent's browser tool works on while the canvas is up: the first (lead) frame when
 * [asked] is empty, else the one whose id ("frame-2") or size ("phone", "1366x768", any case)
 * it names; with two of a size, the first. Or why none, listing the frames there are.
 */
export function pickFrame(frames: readonly SizeFrame[], asked: unknown): { frame: SizeFrame } | { error: string } {
  const listed = () => frames.map((f) => `${f.id} (${f.size}, ${f.width}x${f.height})`).join(", ");
  if (frames.length === 0) return { error: "The Sizes canvas has no frames." };
  if (asked === undefined || asked === null || (typeof asked === "string" && !asked.trim())) return { frame: frames[0] };
  if (typeof asked !== "string") return { error: `frame is a frame id or a size name, as a string. The frames are ${listed()}.` };
  const want = asked.trim().toLowerCase();
  const frame =
    frames.find((f) => f.id.toLowerCase() === want) ??
    frames.find((f) => f.size.toLowerCase() === want) ??
    frames.find((f) => `${f.width}x${f.height}` === want.replace(/\s+/g, "").replace("×", "x"));
  return frame ? { frame } : { error: `There is no frame "${asked.trim()}" on the Sizes canvas. The frames are ${listed()}.` };
}

/** [list] without frame [id]; the last frame stays, so the canvas is never empty. */
export function removeFrame(list: FrameList, id: string): FrameList {
  if (list.frames.length <= 1 || !list.frames.some((f) => f.id === id)) return list;
  return { ...list, frames: list.frames.filter((f) => f.id !== id) };
}

/** The space between frames and above each for its label, in canvas pixels. */
export const FRAME_GAP = 80;
export const LABEL_HEIGHT = 28;

/** Where a frame sits on the canvas: its page's top-left, in canvas (CSS) pixels. */
export type Placed = SizeFrame & { x: number; y: number };

/** The frames in one row, left to right in list order, tops aligned under their labels. */
export function layoutFrames(frames: readonly SizeFrame[]): Placed[] {
  let x = 0;
  return frames.map((frame) => {
    const placed = { ...frame, x, y: LABEL_HEIGHT };
    x += frame.width + FRAME_GAP;
    return placed;
  });
}

/** The box every placed frame and its label fills. */
export function boundsOf(placed: readonly Placed[]): { x: number; y: number; width: number; height: number } {
  if (placed.length === 0) return { x: 0, y: 0, width: 0, height: 0 };
  const right = Math.max(...placed.map((p) => p.x + p.width));
  const bottom = Math.max(...placed.map((p) => p.y + p.height));
  return { x: 0, y: 0, width: right, height: bottom };
}

/** The canvas as seen: translated by [x], [y] screen pixels, then drawn at [zoom]. */
export type View = { x: number; y: number; zoom: number };

export const MIN_ZOOM = 0.05;
export const MAX_ZOOM = 2;
const clampZoom = (z: number): number => Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, z));

/** The view that shows all of [bounds] centred in a [width] by [height] screen, with [margin] pixels round it; never above 1:1. */
export function fitView(bounds: { x: number; y: number; width: number; height: number }, width: number, height: number, margin = 32): View {
  if (bounds.width <= 0 || bounds.height <= 0 || width <= 0 || height <= 0) return { x: margin, y: margin, zoom: 1 };
  const zoom = clampZoom(Math.min(1, (width - margin * 2) / bounds.width, (height - margin * 2) / bounds.height));
  return {
    x: (width - bounds.width * zoom) / 2 - bounds.x * zoom,
    y: (height - bounds.height * zoom) / 2 - bounds.y * zoom,
    zoom,
  };
}

/** [view] zoomed by [factor] about the screen point [at], which stays over the same canvas point. */
export function zoomAt(view: View, factor: number, at: { x: number; y: number }): View {
  const zoom = clampZoom(view.zoom * factor);
  const k = zoom / view.zoom;
  return { x: at.x - (at.x - view.x) * k, y: at.y - (at.y - view.y) * k, zoom };
}

/** Whether placed frame [p] shows at all in a [width] by [height] screen through [view]. */
export function inView(p: Placed, view: View, width: number, height: number): boolean {
  const left = view.x + p.x * view.zoom;
  const top = view.y + p.y * view.zoom;
  return left < width && top < height && left + p.width * view.zoom > 0 && top + p.height * view.zoom > 0;
}
