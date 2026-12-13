// What the page sees of a row dragged out of its window, for main to decide
// whether it pops out (`main/dragOut.ts`, which reads where the pointer really
// is). The page alone is a poor judge: Chromium reports a dragleave with no
// element entered on most leaves, one fires on the row as the drag starts, and
// dragover comes only every few frames, so a single leave said "outside" for a
// drag of a few pixels let go inside. Dragend's own coordinates are no better
// (often 0,0 or the wrong scale). So the page only rules out what it can be
// sure of, and reports how long it last saw the drag outside, which is all
// main has to go by on Wayland, where the pointer and window positions cannot
// be read.
//
// Known limit: Esc pressed while the pointer is outside the window ends the
// drag just as a drop on the desktop does (dropEffect "none", pointer outside),
// so it still pops out.

import type { DragOutSeen } from "../../shared/bridge.ts";

/** A dragover or dragenter this recent before dragend means the pointer was inside the window. */
export const INSIDE_RECENT_MS = 150;
/** A drag that travelled less than this never pops out. */
export const MIN_TRAVEL_PX = 24;
/** A drag that lasted less than this never pops out. */
export const MIN_DRAG_MS = 150;
/** Time seen outside that stands in for travel the page could not measure. */
const OUTSIDE_TRAVEL_MS = 250;

type Pointer = { clientX: number; clientY: number; screenX: number; screenY: number };

export type DragOutWatch = {
  /**
   * Stops watching. Given the dragend's [event], says whether the drag may
   * have been let go outside the window, with what the page saw for main to
   * decide by; null when it surely was not: too short, too small, last seen
   * inside, or taken by a drop target (a DropZone, or another app).
   */
  end(event?: { dataTransfer: { dropEffect: string } | null }): DragOutSeen | null;
};

/** Starts watching a drag that started with [start]; [clock] is in ms. */
export function watchDragOut(start: Pointer, clock: () => number = () => performance.now()): DragOutWatch {
  const startedAt = clock();
  let travel = 0;
  let lastInsideAt: number | null = null;
  let outsideSince: number | null = null;
  // Each event's point against the start in the same units: client for the page's own events, screen for the row's.
  const moved = (dx: number, dy: number) => {
    travel = Math.max(travel, Math.hypot(dx, dy));
  };
  const inside = (event: DragEvent) => {
    lastInsideAt = clock();
    outsideSince = null;
    if (event.clientX || event.clientY) moved(event.clientX - start.clientX, event.clientY - start.clientY);
  };
  const left = (event: DragEvent) => {
    if (event.relatedTarget === null && outsideSince === null) outsideSince = clock();
  };
  // The row's drag events go on outside the window; their last one, at the release, often reads 0,0.
  const dragging = (event: DragEvent) => {
    if (event.screenX || event.screenY) moved(event.screenX - start.screenX, event.screenY - start.screenY);
  };
  document.addEventListener("dragenter", inside);
  document.addEventListener("dragover", inside);
  document.addEventListener("dragleave", left);
  document.addEventListener("drag", dragging);
  let done = false;
  return {
    end(event) {
      if (done) return null;
      done = true;
      document.removeEventListener("dragenter", inside);
      document.removeEventListener("dragover", inside);
      document.removeEventListener("dragleave", left);
      document.removeEventListener("drag", dragging);
      if (!event || event.dataTransfer?.dropEffect !== "none") return null;
      const now = clock();
      if (now - startedAt < MIN_DRAG_MS) return null;
      if (lastInsideAt !== null && now - lastInsideAt < INSIDE_RECENT_MS) return null;
      const outsideFor = outsideSince === null ? 0 : now - outsideSince;
      if (travel < MIN_TRAVEL_PX && outsideFor < OUTSIDE_TRAVEL_MS) return null;
      return { outsideFor };
    },
  };
}
