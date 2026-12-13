// Whether a row dragged out of a window and let go should pop out into a
// window of its own. Main decides, from where the pointer really is: the
// renderer's dragend coordinates are unreliable (often 0,0 or the wrong scale)
// and its dragleave events fire on the smallest movement. Pure, so it is
// tested without Electron. Every point and rect is in the same screen units
// Electron gives (DIP), so scaled displays need nothing of their own.

import type { Point, Rect } from "./poppedPlacement.ts";

/** How far past a window's edge the pointer must be to count as out of it. */
export const OUTSIDE_MARGIN = 8;
/** Without a pointer position, how long the page must have seen the drag outside before the release. */
export const OUTSIDE_FOR_MS = 250;

export type DragOutVerdict = { pop: false } | { pop: true; at?: Point };

/** Whether [p] is within [margin] of [r] or inside it. */
export function near(r: Rect, p: Point, margin = OUTSIDE_MARGIN): boolean {
  return p.x >= r.x - margin && p.x < r.x + r.width + margin && p.y >= r.y - margin && p.y < r.y + r.height + margin;
}

/** A rect that says where a window is: some size, finite numbers. */
const usable = (r: Rect | undefined): r is Rect =>
  !!r && [r.x, r.y, r.width, r.height].every(Number.isFinite) && r.width > 0 && r.height > 0;

export function dragOutVerdict(input: {
  /** Where the pointer is now, from the OS; undefined where it cannot say (Wayland). */
  cursor?: Point;
  /** The bounds of the window the drag came from. */
  own?: Rect;
  /** Every other window of this app: a drop on one of them is not a pop-out. */
  others: readonly Rect[];
  /** How long the page saw the drag outside before it ended, in ms; 0 when it never did. */
  outsideFor: number;
}): DragOutVerdict {
  const { cursor, own, others, outsideFor } = input;
  if (cursor && Number.isFinite(cursor.x) && Number.isFinite(cursor.y) && usable(own)) {
    if (near(own, cursor)) return { pop: false };
    if (others.some((r) => usable(r) && near(r, cursor, 0))) return { pop: false };
    return { pop: true, at: { x: cursor.x, y: cursor.y } };
  }
  // No pointer to go by: the page's word, but only after a real time outside, not one stray leave.
  // With no point the window opens where it would, beside the workspace window.
  return outsideFor >= OUTSIDE_FOR_MS ? { pop: true } : { pop: false };
}
