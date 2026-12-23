// A layout of named parts on lines, each line with a start side and an end
// side: what a thread row (sidebar/rowLayout.ts) and a turn's changes card
// (chat/_lib/turnCard.ts) are laid out as, and what the settings editor
// (settings/_components/PartsEditor.tsx) moves parts about in.

/** A line's two sides: what reads from its start, and what is held at its far end. */
export const SIDES = ["start", "end"] as const;
export type Side = (typeof SIDES)[number];
export type PartLine<P extends string> = Record<Side, P[]>;

/** Lines as a preset writes them down. */
export type FixedLines<P extends string> = readonly { readonly start: readonly P[]; readonly end: readonly P[] }[];

export const copiedLines = <P extends string>(lines: FixedLines<P>): PartLine<P>[] => lines.map((line) => ({ start: [...line.start], end: [...line.end] }));

/** Every part of [line], its start side first. */
export const lineParts = <P extends string>(line: { readonly start: readonly P[]; readonly end: readonly P[] }): P[] => [...line.start, ...line.end];

export const sameLines = <P extends string>(a: FixedLines<P>, b: FixedLines<P>) =>
  a.length === b.length && a.every((line, i) => line.start.join() === b[i]!.start.join() && line.end.join() === b[i]!.end.join());

/** The parts of [all] on none of [lines], in [all]'s order. */
export function partsOff<P extends string>(all: readonly P[], lines: PartLine<P>[]): P[] {
  const shown = new Set(lines.flatMap(lineParts));
  return all.filter((part) => !shown.has(part));
}

/**
 * Stored lines as lines that can be drawn: parts not in [all] are dropped, a
 * part named twice counts once, empty lines go, and no more than [maxLines]
 * are kept (all of them when not given). Null when what is stored is not lines, or none is left.
 */
export function storedLines<P extends string>(raw: unknown, all: readonly P[], maxLines = Infinity): PartLine<P>[] | null {
  if (!Array.isArray(raw)) return null;
  const seen = new Set<P>();
  const side = (each: unknown): P[] => (Array.isArray(each) ? each.filter((part): part is P => all.includes(part as P)).filter((part) => !seen.has(part) && seen.add(part)) : []);
  const lines = raw
    .filter((line): line is Record<string, unknown> => !!line && typeof line === "object")
    .map((line): PartLine<P> => ({ start: side(line.start), end: side(line.end) }))
    .filter((line) => lineParts(line).length > 0);
  // Lines past the most allowed join the last one allowed, so a part stored on them stays on the layout.
  for (const extra of lines.splice(maxLines)) {
    const last = lines[maxLines - 1]!;
    last.start.push(...extra.start);
    last.end.push(...extra.end);
  }
  return lines.length > 0 ? lines : null;
}

/** A part's place in a layout. */
export type PartPlace = { line: number; side: Side; at: number };

/** Where a part is to go: a place on a line, or a line of its own put in before line `newLine`. */
export type PartTarget = PartPlace | { newLine: number; side: Side };

/**
 * [lines] with [part] taken from [from] (nowhere when it is off the layout)
 * and put at [to], or taken off when there is no [to]. [to] counts lines and
 * places as they are before the part is taken out; the line it leaves empty
 * goes, and one that was empty already stays, for the editor's added lines.
 * Asked to take the [required] part off, or for more than [maxLines], the
 * lines come back as they were.
 */
export function movedPart<P extends string>(lines: PartLine<P>[], part: P, from: PartPlace | null, to: PartTarget | null, rules: { required: P; maxLines?: number }): PartLine<P>[] {
  if (!to && part === rules.required) return lines;
  const next = copiedLines(lines);
  const left = from && next[from.line]!;
  if (from) left![from.side].splice(from.at, 1);
  if (to && "newLine" in to) {
    next.splice(to.newLine, 0, { start: [], end: [], [to.side]: [part] });
  } else if (to) {
    // Taken from earlier on the same side of the line, every later place is one nearer.
    const earlier = from && from.line === to.line && from.side === to.side && from.at < to.at ? 1 : 0;
    next[to.line]![to.side].splice(Math.max(0, to.at - earlier), 0, part);
  }
  const kept = next.filter((line) => line !== left || lineParts(line).length > 0);
  return kept.length > (rules.maxLines ?? Infinity) ? lines : kept;
}

/** [lines] with the line at [from] put in before line [before], counted as they are before it is taken out. */
export function movedLine<P extends string>(lines: PartLine<P>[], from: number, before: number): PartLine<P>[] {
  const next = [...lines];
  const [line] = next.splice(from, 1);
  next.splice(before > from ? before - 1 : before, 0, line!);
  return next;
}
