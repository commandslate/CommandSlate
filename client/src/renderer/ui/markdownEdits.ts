// The markdown editor's format edits: each
// takes the text and its selection and gives both back, so the value stays
// plain markdown.

/** A field's text and its selection, `start <= end`. */
export type Edit = { text: string; start: number; end: number };

/** How many of `ch` run backwards from `index` (exclusive). */
function runBefore(text: string, index: number, ch: string): number {
  let n = 0;
  while (index - n - 1 >= 0 && text[index - n - 1] === ch) n++;
  return n;
}

/** How many of `ch` run forwards from `index` (inclusive). */
function runAfter(text: string, index: number, ch: string): number {
  let n = 0;
  while (index + n < text.length && text[index + n] === ch) n++;
  return n;
}

/**
 * Whether a run of `run` marker characters may have `m` of them taken off, so
 * a shorter marker never eats a longer one (italic on `**bold**` nests): the
 * run is exactly the marker, or the `***` triple and the marker one of its halves.
 */
const runYields = (run: number, m: number, ch: string) => run === m || (ch === "*" && run === 3 && m < 3);

const clamp = ({ text, start, end }: Edit) => {
  const from = Math.max(0, Math.min(start, text.length));
  return { from, to: Math.max(from, Math.min(end, text.length)) };
};

/**
 * Toggles `marker` (`**`, `*` or a backtick) round the selection, seeing
 * markers just inside or just outside it. With nothing selected it puts the
 * pair in with the caret between.
 */
export function inlineMarker(value: Edit, marker: string): Edit {
  const { text } = value;
  const { from: start, to: end } = clamp(value);
  const m = marker.length;
  const ch = marker[0]!;

  // The `>= 2 * m` guard keeps both ends from being the same run.
  if (end - start >= 2 * m && runYields(runAfter(text, start, ch), m, ch) && runYields(runBefore(text, end, ch), m, ch)) {
    return { text: text.slice(0, start) + text.slice(start + m, end - m) + text.slice(end), start, end: end - 2 * m };
  }
  if (start >= m && end + m <= text.length && runYields(runBefore(text, start, ch), m, ch) && runYields(runAfter(text, end, ch), m, ch)) {
    return { text: text.slice(0, start - m) + text.slice(start, end) + text.slice(end + m), start: start - m, end: end - m };
  }
  const wrapped = text.slice(0, start) + marker + text.slice(start, end) + marker + text.slice(end);
  return { text: wrapped, start: start + m, end: end + m };
}

/** Toggles `prefix` (`## `, `- `) on every line the selection touches; off when all of them have it. */
export function linePrefix(value: Edit, prefix: string): Edit {
  const { text } = value;
  const { from: caret, to: selEnd } = clamp(value);
  const blockStart = text.lastIndexOf("\n", caret === 0 ? 0 : caret - 1) + 1;
  const nextBreak = text.indexOf("\n", selEnd);
  const blockEnd = nextBreak === -1 ? text.length : nextBreak;
  const lines = text.slice(blockStart, blockEnd).split("\n");
  const allPrefixed = lines.every((line) => line.startsWith(prefix));
  const rewritten = lines.map((line) => (allPrefixed ? line.slice(prefix.length) : prefix + line)).join("\n");
  return { text: text.slice(0, blockStart) + rewritten + text.slice(blockEnd), start: blockStart, end: blockStart + rewritten.length };
}

/** Puts a markdown link in and selects the part still to fill: `url` when text was selected, `text` otherwise. */
export function link(value: Edit): Edit {
  const label = "text";
  const target = "url";
  const { text } = value;
  const { from: start, to: end } = clamp(value);
  const selected = text.slice(start, end);
  const inserted = `[${selected || label}](${target})`;
  const holeStart = selected ? start + inserted.length - target.length - 1 : start + 1;
  const holeLength = selected ? target.length : label.length;
  return { text: text.slice(0, start) + inserted + text.slice(end), start: holeStart, end: holeStart + holeLength };
}
