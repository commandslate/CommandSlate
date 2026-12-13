// Which tabs of a strip stay out when they do not all fit, shared by the
// deck's own strip and its Terminal's.

/**
 * The tabs that fit [room] at their [width], in order: all of them when
 * they do; else the [front] tab and, from the left, as many others as fit
 * beside it and a [more] button wide, which the rest fold behind.
 */
export function fitting<T>(tabs: T[], front: T | undefined, width: (tab: T) => number, room: number, more: number): T[] {
  if (tabs.reduce((sum, t) => sum + width(t), 0) <= room) return tabs;
  let left = room - more - (front === undefined ? 0 : width(front));
  const fits = new Set<T>(front === undefined ? [] : [front]);
  for (const tab of tabs) {
    if (tab === front) continue;
    if (width(tab) > left) break;
    left -= width(tab);
    fits.add(tab);
  }
  // With no room for even one, the first stays out.
  if (fits.size === 0) return tabs.slice(0, 1);
  return tabs.filter((t) => fits.has(t));
}

/**
 * The deck's strip, as an editor's view icons give way: every tab named
 * when all fit; else the [front] one named and the rest as their icons
 * alone ([compact] wide); else, those icons not fitting either, [fitting]'s
 * fold behind a [more] button. Says which tabs show and which of those are
 * icons.
 */
export function adapting<T>(
  tabs: T[],
  front: T | undefined,
  full: (tab: T) => number,
  compact: (tab: T) => number,
  room: number,
  more: number,
): { shown: T[]; icons: Set<T> } {
  if (tabs.reduce((sum, t) => sum + full(t), 0) <= room) return { shown: tabs, icons: new Set() };
  const width = (t: T) => (t === front ? full(t) : compact(t));
  const others = tabs.filter((t) => t !== front);
  if (tabs.reduce((sum, t) => sum + width(t), 0) <= room) return { shown: tabs, icons: new Set(others) };
  const shown = fitting(tabs, front, width, room, more);
  return { shown, icons: new Set(shown.filter((t) => t !== front)) };
}
