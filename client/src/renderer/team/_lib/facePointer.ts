// One window-level pointer listener for every full-motion face on screen:
// a face joins while it moves fully, caches its bounding rect across moves,
// and refreshes that cache only on scroll or resize.

export type ScreenPoint = { x: number; y: number };

type OnPoint = (point: ScreenPoint | null, rect: DOMRect | null) => void;
type Entry = { element: Element; rect: DOMRect | null; onPoint: OnPoint };

const entries = new Set<Entry>();
let lastPoint: ScreenPoint | null = null;
let layoutFrame = 0;

function deliver(entry: Entry, point: ScreenPoint | null) {
  if (!point) {
    entry.onPoint(null, null);
    return;
  }
  entry.rect ??= entry.element.getBoundingClientRect();
  entry.onPoint(point, entry.rect);
}

function onMove(event: PointerEvent) {
  lastPoint = { x: event.clientX, y: event.clientY };
  for (const entry of entries) deliver(entry, lastPoint);
}

function onLeave() {
  lastPoint = null;
  for (const entry of entries) entry.onPoint(null, null);
}

function onLayout() {
  for (const entry of entries) entry.rect = null;
  if (!lastPoint || layoutFrame) return;
  layoutFrame = requestAnimationFrame(() => {
    layoutFrame = 0;
    if (!lastPoint) return;
    for (const entry of entries) deliver(entry, lastPoint);
  });
}

function attach() {
  window.addEventListener("pointermove", onMove, { passive: true });
  document.documentElement.addEventListener("pointerleave", onLeave);
  window.addEventListener("blur", onLeave);
  window.addEventListener("scroll", onLayout, { capture: true, passive: true });
  window.addEventListener("resize", onLayout, { passive: true });
}

function detach() {
  window.removeEventListener("pointermove", onMove);
  document.documentElement.removeEventListener("pointerleave", onLeave);
  window.removeEventListener("blur", onLeave);
  window.removeEventListener("scroll", onLayout, { capture: true });
  window.removeEventListener("resize", onLayout);
  if (layoutFrame) {
    cancelAnimationFrame(layoutFrame);
    layoutFrame = 0;
  }
  lastPoint = null;
}

/** Tracks the window pointer for [element] with a cached bounding rect; returns the leave. */
export function joinFacePointer(element: Element, onPoint: OnPoint): () => void {
  const entry: Entry = { element, rect: null, onPoint };
  const first = entries.size === 0;
  entries.add(entry);
  if (first) attach();
  return () => {
    entries.delete(entry);
    if (entries.size === 0) detach();
  };
}
