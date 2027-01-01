// The timeline draws only the rows near what is in view. These work out
// where each row sits from the heights measured so far (a guess for the
// rest), which rows to draw, and where to scroll so the row the operator
// was reading stays put when rows above it come or change size.

/** A row this many pixels high until it is measured: a short message. */
export const GUESS = 56;
/** Rows drawn beyond the view on each side, in screens. */
const OVERSCAN = 1.5;
/** A drawn row stays drawn out to here: one at the edge that changes height as it is drawn would come and go for ever. */
const KEEP = 2.25;

/**
 * The kind of row a key names, for guessing its height from rows like it:
 * its head ("fold", "agents", "card", "changes") and, for a message or step,
 * the letter its id ends in.
 */
export function kindOf(key: string): string {
  const head = /^[a-z]+(?=[:-])/.exec(key)?.[0] ?? key;
  const tail = /:([a-z])$/.exec(key)?.[1];
  return tail ? `${head}:${tail}` : head;
}

/** A row not measured yet: as tall as the rows of its kind measured so far, else [GUESS]. */
export function guesser(heights: ReadonlyMap<string, number>): (key: string) => number {
  const sums = new Map<string, { total: number; count: number }>();
  for (const [key, h] of heights) {
    const kind = kindOf(key);
    const s = sums.get(kind) ?? { total: 0, count: 0 };
    s.total += h;
    s.count += 1;
    sums.set(kind, s);
  }
  return (key) => {
    const s = sums.get(kindOf(key));
    return s ? s.total / s.count : GUESS;
  };
}

/**
 * Where each row starts, and the whole height as the last entry. [gap] is
 * the space between two rows, as the column's own. A row not measured counts
 * as [guess], by default as tall as the rows of its kind.
 */
export function offsets(keys: readonly string[], heights: ReadonlyMap<string, number>, gap: number, guess: number | ((key: string) => number) = guesser(heights)): number[] {
  const tops = new Array<number>(keys.length + 1);
  const guessOf = typeof guess === "number" ? () => guess : guess;
  let at = 0;
  for (let i = 0; i < keys.length; i++) {
    tops[i] = at;
    at += (heights.get(keys[i]!) ?? guessOf(keys[i]!)) + (i < keys.length - 1 ? gap : 0);
  }
  tops[keys.length] = at;
  return tops;
}

/** The first row whose bottom is below [y]. */
function rowAt(tops: readonly number[], y: number): number {
  const n = tops.length - 1;
  let lo = 0;
  let hi = n;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (tops[mid + 1]! <= y) lo = mid + 1;
    else hi = mid;
  }
  return Math.min(lo, Math.max(0, n - 1));
}

/** The rows to draw, [start, end), for a view [top] down and [height] tall. */
export function range(tops: readonly number[], top: number, height: number, overscan = OVERSCAN): { start: number; end: number } {
  const n = tops.length - 1;
  if (n <= 0) return { start: 0, end: 0 };
  const margin = height * overscan;
  const start = rowAt(tops, Math.max(0, top - margin));
  const end = rowAt(tops, top + height + margin) + 1;
  return { start, end: Math.min(n, end) };
}

/** The rows to draw as [range] has them, keeping those already drawn ([held]) until they are well out of view. */
export function steadyRange(tops: readonly number[], top: number, height: number, held: { start: number; end: number } | null): { start: number; end: number } {
  const want = range(tops, top, height);
  // Nothing drawn is near the view: a jump.
  if (!held || held.end <= want.start || held.start >= want.end) return want;
  const keep = range(tops, top, height, KEEP);
  return { start: Math.min(want.start, Math.max(keep.start, held.start)), end: Math.max(want.end, Math.min(keep.end, held.end)) };
}

/** Where a view was, with the rows and offsets that place was read against. */
export type Seen = { top: number; height: number; keys: readonly string[]; tops: readonly number[] };

/**
 * [seen]'s top against new offsets: as far from the foot when [atFoot], else
 * as far into the row it was in. A top read against the old offsets points at
 * other rows in the new ones, since each row measured moves the guess for all
 * those that are not.
 */
export function carry(seen: Seen, keys: readonly string[], tops: readonly number[], atFoot: boolean): number {
  if (seen.keys === keys && seen.tops === tops) return seen.top;
  const anchor = atFoot ? null : anchorOf(seen.keys, seen.tops, seen.top);
  const to = anchor && restore(keys, tops, anchor);
  return to ?? tops[keys.length]! - (seen.tops[seen.keys.length]! - seen.top);
}

/** The row the operator is reading, and how far into it the view starts. */
export type Anchor = { key: string; into: number };

/** The anchor for a view [top] down: the first row in it. */
export function anchorOf(keys: readonly string[], tops: readonly number[], top: number): Anchor | null {
  if (!keys.length) return null;
  const i = rowAt(tops, top);
  return { key: keys[i]!, into: top - tops[i]! };
}

/** Where to scroll so [anchor]'s row is where it was; null when the row is gone. */
export function restore(keys: readonly string[], tops: readonly number[], anchor: Anchor): number | null {
  const i = keys.indexOf(anchor.key);
  return i < 0 ? null : Math.max(0, tops[i]! + anchor.into);
}
