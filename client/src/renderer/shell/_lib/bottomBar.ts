// The bottom bar's layout as data: which segments it shows, in what order.
// The gap is a segment too, so moving one past it moves it to the other side.

const BAR_ITEMS = ["search", "terminal", "runs", "launch", "gap", "call", "whisper", "resources", "accounts", "usage", "sessions", "worktrees", "engine"] as const;
export type BarItem = (typeof BAR_ITEMS)[number];

export type BarLayout = {
  /** Every segment once, left to right. */
  order: BarItem[];
  /** The segments left off the bar. The gap is never hidden. */
  hidden: BarItem[];
};

export const DEFAULT_BAR: BarLayout = { order: [...BAR_ITEMS], hidden: [] };

/** When the window is too narrow for every segment: the first here moves into the overflow menu first. */
export const OVERFLOW_ORDER: BarItem[] = ["sessions", "worktrees", "usage", "accounts", "resources", "engine", "whisper", "call", "runs", "launch", "terminal", "search"];

const isItem = (x: unknown): x is BarItem => typeof x === "string" && (BAR_ITEMS as readonly string[]).includes(x);

/**
 * A layout as read back from storage: unknown names dropped, each segment
 * once, and one added since it was saved put back where the default has it.
 */
export function normalize(raw: unknown): BarLayout {
  const value = (raw ?? {}) as { order?: unknown; hidden?: unknown };
  const order = [...new Set(Array.isArray(value.order) ? value.order.filter(isItem) : [])];
  for (const item of BAR_ITEMS) {
    if (order.includes(item)) continue;
    // After the default's segment before it, so a new one lands on its own side.
    const before = BAR_ITEMS.slice(0, BAR_ITEMS.indexOf(item)).reverse().find((x) => order.includes(x));
    order.splice(before ? order.indexOf(before) + 1 : 0, 0, item);
  }
  const hidden = [...new Set(Array.isArray(value.hidden) ? value.hidden.filter(isItem) : [])].filter((x) => x !== "gap");
  return { order, hidden };
}

/** Shows or hides [item]. */
export function toggle(layout: BarLayout, item: BarItem): BarLayout {
  if (item === "gap") return layout;
  const hidden = layout.hidden.includes(item) ? layout.hidden.filter((x) => x !== item) : [...layout.hidden, item];
  return { ...layout, hidden };
}

/** Moves [item] to [index] in the order, counted after it is taken out. */
export function moveTo(layout: BarLayout, item: BarItem, index: number): BarLayout {
  const rest = layout.order.filter((x) => x !== item);
  const at = Math.max(0, Math.min(index, rest.length));
  return { ...layout, order: [...rest.slice(0, at), item, ...rest.slice(at)] };
}

/** Moves [item] one place left (-1) or right (+1). */
export const step = (layout: BarLayout, item: BarItem, by: -1 | 1): BarLayout => moveTo(layout, item, layout.order.indexOf(item) + by);

export const sameLayout = (a: BarLayout, b: BarLayout): boolean => a.order.join() === b.order.join() && [...a.hidden].sort().join() === [...b.hidden].sort().join();

const KEY = "cs.bottomBar";

export function savedBar(): BarLayout {
  try {
    return normalize(JSON.parse(localStorage.getItem(KEY) ?? "null"));
  } catch {
    // A damaged entry starts over at the default.
    return DEFAULT_BAR;
  }
}

export function saveBar(layout: BarLayout): void {
  if (sameLayout(layout, DEFAULT_BAR)) localStorage.removeItem(KEY);
  else localStorage.setItem(KEY, JSON.stringify(layout));
}
