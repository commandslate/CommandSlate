// Reads what is selected in the window as a quote. A view offers its text by
// marking it: `data-cite` (`reply`, `diff` or `file`) on what holds it, with
// `data-cite-path` and `data-cite-repo` for a file's. A diff marks each line
// `data-cite-row` with its `data-old` and `data-new` numbers and
// `data-kind`, and a file's numbered text is `data-cite-lines`; both are
// quoted as whole lines, so the quote says which.
import { quotedText, type Quote, type QuoteSource } from "./quotes.ts";

/** A selection that can be cited, and the box it covers on screen. */
export type Citation = { quote: Quote; box: { top: number; bottom: number; left: number; right: number } };

const scopeOf = (node: Node | null): HTMLElement | null => (node instanceof Element ? node : (node?.parentElement ?? null))?.closest<HTMLElement>("[data-cite]") ?? null;

const count = (text: string, piece: string) => text.split(piece).length - 1;

/** The file a scope shows, with the lines read from it. */
function fileSource(scope: HTMLElement, kind: "file" | "diff", lines?: { from: number; to: number; old?: boolean }): QuoteSource | null {
  const path = scope.dataset.citePath;
  if (!path) return null;
  return { kind, path, ...(scope.dataset.citeRepo ? { repo: scope.dataset.citeRepo } : {}), ...lines };
}

/** Whether [range] covers some of [node]'s content, not merely touching its edge. */
function covers(range: Range, node: Node): boolean {
  const content = document.createRange();
  content.selectNodeContents(node);
  // The selection ends after the content starts, and starts before it ends.
  return range.compareBoundaryPoints(Range.START_TO_END, content) > 0 && range.compareBoundaryPoints(Range.END_TO_START, content) < 0;
}

const GLYPH: Record<string, string> = { add: "+", remove: "-", context: " " };

/** Side-by-side rows in a diff's own order: a change's removed lines, then the lines that replaced them. */
function unpaired(rows: HTMLElement[]): HTMLElement[] {
  const out: HTMLElement[] = [];
  let added: HTMLElement[] = [];
  for (const row of rows) {
    if (row.dataset.kind === "add") added.push(row);
    else if (row.dataset.kind === "remove") out.push(row);
    else {
      out.push(...added, row);
      added = [];
    }
  }
  return [...out, ...added];
}

/** The diff lines a selection touches, each whole and marked as the diff marks it. */
function fromDiff(scope: HTMLElement, range: Range): Quote | null {
  // Side by side, a line that did not change is drawn on both sides: it is quoted once.
  const seen = new Set<string>();
  const touched = [...scope.querySelectorAll<HTMLElement>("[data-cite-row]")].filter((row) => {
    if (!covers(range, row.querySelector("[data-cite-text]") ?? row)) return false;
    const line = `${row.dataset.kind} ${row.dataset.old} ${row.dataset.new}`;
    return !seen.has(line) && seen.add(line);
  });
  if (touched.length === 0) return null;
  const rows = scope.dataset.layout === "split" ? unpaired(touched) : touched;
  const numbers = (side: "old" | "new") => rows.flatMap((row) => (row.dataset[side] ? [Number(row.dataset[side])] : []));
  const after = numbers("new");
  const before = after.length > 0 ? [] : numbers("old");
  const at = after.length > 0 ? after : before;
  const source = fileSource(scope, "diff", at.length > 0 ? { from: Math.min(...at), to: Math.max(...at), ...(before.length > 0 ? { old: true } : {}) } : undefined);
  if (!source) return null;
  const text = rows.map((row) => `${GLYPH[row.dataset.kind ?? "context"] ?? " "}${(row.querySelector("[data-cite-text]") ?? row).textContent?.replace(/^ $/, "") ?? ""}`).join("\n");
  return { source, text: quotedText(text), comment: "" };
}

/** The lines of [whole] that run from offset [start] to [end], and their numbers. */
function linesBetween(whole: string, start: number, end: number): { from: number; to: number; text: string } {
  const from = 1 + count(whole.slice(0, start), "\n");
  // A selection that ends on a line break stops at the line before it.
  const last = end > start && whole[end - 1] === "\n" ? end - 1 : end;
  const to = Math.max(from, 1 + count(whole.slice(0, last), "\n"));
  return { from, to, text: whole.split("\n").slice(from - 1, to).join("\n") };
}

/** The whole lines of a file's numbered text a selection touches. */
function fromFileLines(scope: HTMLElement, text: HTMLElement, range: Range): Quote | null {
  const inside = range.cloneRange();
  if (!text.contains(inside.startContainer)) inside.setStart(text, 0);
  if (!text.contains(inside.endContainer)) inside.setEnd(text, text.childNodes.length);
  const lead = document.createRange();
  lead.setStart(text, 0);
  lead.setEnd(inside.startContainer, inside.startOffset);
  const start = lead.toString().length;
  const lines = linesBetween(text.textContent ?? "", start, start + inside.toString().length);
  const source = fileSource(scope, "file", { from: lines.from, to: lines.to });
  return source && lines.text.trim() ? { source, text: quotedText(lines.text), comment: "" } : null;
}

/** What is selected in a file being edited: its whole lines, as the field holds them. */
function fromField(field: HTMLTextAreaElement): Citation | null {
  const scope = scopeOf(field);
  if (!scope || scope.dataset.cite !== "file" || field.selectionStart === field.selectionEnd) return null;
  const lines = linesBetween(field.value, field.selectionStart, field.selectionEnd);
  const source = fileSource(scope, "file", { from: lines.from, to: lines.to });
  if (!source || !lines.text.trim()) return null;
  // A field does not say where its selection is drawn: the action sits at its top right corner.
  const box = field.getBoundingClientRect();
  return { quote: { source, text: quotedText(lines.text), comment: "" }, box: { top: box.top + 28, bottom: box.top + 28, left: box.right - 120, right: box.right } };
}

/** The selection as a quote, or null when nothing citable is selected. */
export function readCitation(): Citation | null {
  const focused = document.activeElement;
  if (focused instanceof HTMLTextAreaElement && scopeOf(focused)) return fromField(focused);
  const selection = document.getSelection();
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) return null;
  const range = selection.getRangeAt(0);
  const starts = scopeOf(range.startContainer);
  const ends = scopeOf(range.endContainer);
  const scope = starts ?? ends;
  // One view at a time: a selection across two replies or two files is not one quote.
  if (!scope || (starts && ends && starts !== ends)) return null;
  const inside = range.cloneRange();
  if (!starts) inside.setStart(scope, 0);
  if (!ends) inside.setEnd(scope, scope.childNodes.length);
  // A triple click ends at the start of the next block: that much outside is no words.
  if (range.toString().trim() !== inside.toString().trim()) return null;

  const kind = scope.dataset.cite;
  let quote: Quote | null = null;
  if (kind === "diff") quote = fromDiff(scope, inside);
  else if (kind === "file") {
    const numbered = scope.querySelector<HTMLElement>("[data-cite-lines]");
    if (numbered && inside.intersectsNode(numbered)) quote = fromFileLines(scope, numbered, inside);
    else {
      // A page drawn from the file, which has no lines to number.
      const source = fileSource(scope, "file");
      const text = quotedText(selection.toString());
      quote = source && text.trim() ? { source, text, comment: "" } : null;
    }
  } else if (kind === "reply") {
    const text = quotedText(selection.toString());
    quote = text.trim() ? { source: { kind: "reply" }, text, comment: "" } : null;
  }
  if (!quote) return null;
  const box = inside.getBoundingClientRect();
  // Nothing drawn: the view is hidden behind another tab.
  if (box.width === 0 && box.height === 0) return null;
  return { quote, box: { top: box.top, bottom: box.bottom, left: box.left, right: box.right } };
}

/** Lets go of the selection once it has been cited. */
export function clearCitation(): void {
  const focused = document.activeElement;
  if (focused instanceof HTMLTextAreaElement && scopeOf(focused)) focused.setSelectionRange(focused.selectionEnd, focused.selectionEnd);
  document.getSelection()?.removeAllRanges();
}
