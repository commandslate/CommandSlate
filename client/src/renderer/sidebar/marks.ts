// The thread list's multi-selection: Cmd/Ctrl-click
// toggles a thread, Shift-click takes the range from the last marked one, and
// a plain click clears the marks and opens the thread. Delete closes the
// marked threads behind one confirmation (see Sidebar).
import { useSyncExternalStore } from "react";

type Marks = { ids: ReadonlySet<string>; anchor: string | null };

let marks: Marks = { ids: new Set(), anchor: null };
/** Every thread row in the order drawn (groups, then the open Archive), so a Shift range reads the screen. */
let drawn: readonly string[] = [];
const listeners = new Set<() => void>();

const subscribe = (listener: () => void) => (listeners.add(listener), () => void listeners.delete(listener));
const put = (next: Marks) => {
  marks = next;
  for (const listener of listeners) listener();
};

/** The rows on screen, top to bottom. Marks on rows that left the list drop. */
export function setDrawnOrder(order: readonly string[]): void {
  drawn = order;
  const kept = [...marks.ids].filter((id) => order.includes(id));
  if (kept.length !== marks.ids.size) put({ ids: new Set(kept), anchor: marks.anchor && order.includes(marks.anchor) ? marks.anchor : null });
}

export function clearMarks(): void {
  if (marks.ids.size > 0 || marks.anchor) put({ ids: new Set(), anchor: null });
}

/** The marked threads in drawn order. */
export const markedIds = (): string[] => drawn.filter((id) => marks.ids.has(id));

/**
 * Routes a row click. A modifier click marks rows and returns true; a plain
 * one clears the marks and returns false, so the row opens its thread.
 * [current] is the open thread: the first toggle takes it along, as a
 * Finder list does, so the pair reads as a selection of two.
 */
export function markClick(e: { shiftKey: boolean; metaKey: boolean; ctrlKey: boolean }, id: string, current: string | null): boolean {
  const toggle = e.metaKey || e.ctrlKey;
  const range = e.shiftKey;
  if (!toggle && !range) {
    clearMarks();
    return false;
  }
  const ids = new Set(toggle ? marks.ids : []);
  if (range) {
    const from = marks.anchor ?? current;
    const a = from === null ? -1 : drawn.indexOf(from);
    const b = drawn.indexOf(id);
    if (a < 0 || b < 0) ids.add(id);
    else for (const other of drawn.slice(Math.min(a, b), Math.max(a, b) + 1)) ids.add(other);
    put({ ids, anchor: marks.anchor ?? from ?? id });
    return true;
  }
  if (ids.size === 0 && current !== null && current !== id && drawn.includes(current)) ids.add(current);
  if (!ids.delete(id)) ids.add(id);
  put({ ids, anchor: id });
  return true;
}

/** Whether [id]'s row is marked; a row redraws only when its own mark moves. */
export const useMarked = (id: string): boolean => useSyncExternalStore(subscribe, () => marks.ids.has(id));
