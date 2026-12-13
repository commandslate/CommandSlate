// Where a tooltip goes: under what it names, centred on it, or above when
// there is no room below; slid along so it never crosses a window edge.

/** How near a window edge a tooltip may come. */
export const EDGE = 6;
/** The gap between what is named and its tooltip. */
export const GAP = 6;

type Box = { left: number; top: number; width: number; height: number };

export type Placed = { left: number; top: number; side: "below" | "above" };

/** The tooltip's top-left for a [tip] of its measured size naming [at], in a window [view] wide and tall. */
export function placeTip(at: Box, tip: { width: number; height: number }, view: { width: number; height: number }): Placed {
  const below = at.top + at.height + GAP;
  const above = at.top - GAP - tip.height;
  const fitsBelow = below + tip.height + EDGE <= view.height;
  // Above only when it fits there and not below; with room on neither side, below and clamped.
  const side = fitsBelow || above < EDGE ? "below" : "above";
  const top = side === "below" ? Math.max(EDGE, Math.min(below, view.height - EDGE - tip.height)) : above;
  const centred = at.left + at.width / 2 - tip.width / 2;
  const left = Math.max(EDGE, Math.min(centred, view.width - EDGE - tip.width));
  return { left: Math.round(left), top: Math.round(top), side };
}
