// Where a popped thread's or teammate's window opens, the way a companion
// window should: where it was last left; else under the pointer that dragged
// it out; else beside the workspace window rather than on top of it. Always
// whole on one screen. Pure, so it is tested without Electron.

export type Rect = { x: number; y: number; width: number; height: number };
export type Point = { x: number; y: number };

/** The gap left between the workspace window and one opened beside it. */
const GAP = 12;
/** How far each further popped window steps down and in, so none hides another. */
export const CASCADE = 28;
/** How much of a remembered window's top edge must be on a screen for it to open there again. */
const GRIP = 80;
/** How far below a drag's drop point the window's top edge sits: the pointer lands in its title bar. */
const UNDER_POINTER = 18;

const contains = (r: Rect, p: Point) => p.x >= r.x && p.x < r.x + r.width && p.y >= r.y && p.y < r.y + r.height;

/** The width of what [a] and [b] share, or 0. */
const overlapX = (a: Rect, b: Rect) => Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x));

/** The screen whose work area holds [p], else the nearest. */
function screenAt(screens: readonly Rect[], p: Point): Rect {
  const holding = screens.find((s) => contains(s, p));
  if (holding) return holding;
  const distance = (s: Rect) => Math.hypot(Math.max(s.x - p.x, 0, p.x - (s.x + s.width)), Math.max(s.y - p.y, 0, p.y - (s.y + s.height)));
  return [...screens].sort((a, b) => distance(a) - distance(b))[0];
}

/** [r] moved, and shrunk if it must be, to lie whole within [area]. */
export function clampInto(r: Rect, area: Rect): Rect {
  const width = Math.min(r.width, area.width);
  const height = Math.min(r.height, area.height);
  const x = Math.min(Math.max(r.x, area.x), area.x + area.width - width);
  const y = Math.min(Math.max(r.y, area.y), area.y + area.height - height);
  return { x: Math.round(x), y: Math.round(y), width: Math.round(width), height: Math.round(height) };
}

/** Whether enough of [r]'s title bar is on one of [screens] to grab it there. */
export function reachable(r: Rect, screens: readonly Rect[]): boolean {
  const bar: Rect = { x: r.x, y: r.y, width: r.width, height: 1 };
  return screens.some((s) => r.y >= s.y && r.y < s.y + s.height - GRIP && overlapX(bar, s) >= Math.min(GRIP, r.width));
}

export function placePopped(input: {
  /** Its size when it has none of its own yet. */
  size: { width: number; height: number };
  /** Where it was when last closed. */
  saved?: Rect;
  /** The screen point a drag out of the workspace window was let go at. */
  at?: Point;
  /** The workspace window. */
  beside?: Rect;
  /** How many popped windows are open already. */
  open: number;
  /** Each screen's work area: without the menu bar, Dock or taskbar. */
  screens: readonly Rect[];
}): Rect {
  const { size, saved, at, beside, open, screens } = input;
  if (screens.length === 0) return { x: 0, y: 0, ...size };
  if (saved && reachable(saved, screens)) return clampInto(saved, screenAt(screens, { x: saved.x + Math.min(GRIP, saved.width) / 2, y: saved.y }));
  if (at) {
    const area = screenAt(screens, at);
    return clampInto({ x: at.x - size.width / 2, y: at.y - UNDER_POINTER, ...size }, area);
  }
  const step = open * CASCADE;
  if (beside) {
    const area = screenAt(screens, { x: beside.x + beside.width / 2, y: beside.y + beside.height / 2 });
    const top = beside.y + step;
    const right = beside.x + beside.width + GAP;
    if (right + size.width <= area.x + area.width) return clampInto({ x: right, y: top, ...size }, area);
    const left = beside.x - GAP - size.width;
    if (left >= area.x) return clampInto({ x: left, y: top, ...size }, area);
    // No room either side: over the workspace window's right-hand side, which holds its deck, not its chat.
    return clampInto({ x: beside.x + beside.width - size.width - 2 * CASCADE - step, y: beside.y + 2 * CASCADE + step, ...size }, area);
  }
  const area = screens[0];
  return clampInto({ x: area.x + (area.width - size.width) / 2 + step, y: area.y + (area.height - size.height) / 2 + step, ...size }, area);
}
