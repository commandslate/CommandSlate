// Find-in-chat. Which messages hold the query comes from the engine, which
// searches the whole chat, or from the messages loaded; the timeline brings
// the one the search is on into view, and the matches are ranges over the
// text then on the page, painted with the CSS Custom Highlight API, so no
// message component has to know that a search is going on.

import type { ChatMessage } from "../../../engine/wire.ts";

const ALL = "chat-find";
const CURRENT = "chat-find-current";

/** A message that holds the query, and how often. */
export type FindHit = { id: string; count: number };

const occurrences = (text: string, needle: string): number => {
  let n = 0;
  for (let at = text.indexOf(needle); at !== -1; at = text.indexOf(needle, at + needle.length)) n++;
  return n;
};

/**
 * The [messages] that hold [query], oldest first: a step by its verb and what
 * it acted on, a thought by its first line, anything else by its words, as
 * the engine's own search reads them.
 */
export function findInMessages(messages: readonly ChatMessage[], query: string): FindHit[] {
  const needle = query.toLowerCase();
  if (!needle) return [];
  const hits: FindHit[] = [];
  for (const m of messages) {
    const text = m.kind === "tool" ? `${m.text}\n${m.detail ?? ""}` : m.kind === "thinking" ? (m.text.split("\n")[0] ?? "") : m.text;
    const count = occurrences(text.toLowerCase(), needle);
    if (count > 0) hits.push({ id: m.id, count });
  }
  return hits;
}

/** Which hit match [index] of all of them falls in, and which of that hit's it is. */
export function hitOf(hits: readonly FindHit[], index: number): { hit: FindHit; nth: number } | null {
  let left = index;
  for (const hit of hits) {
    if (left < hit.count) return { hit, nth: left };
    left -= hit.count;
  }
  return null;
}

/** Both name the same messages, as often each. */
export function sameHits(a: readonly FindHit[], b: readonly FindHit[]): boolean {
  return a.length === b.length && a.every((h, i) => h.id === b[i]!.id && h.count === b[i]!.count);
}

/** Every match the hits count. */
export const countOf = (hits: readonly FindHit[]): number => hits.reduce((n, h) => n + h.count, 0);

/** Every place `query` appears in the text under `root`, in reading order. Case is ignored. */
export function findRanges(root: HTMLElement, query: string): Range[] {
  const needle = query.toLowerCase();
  if (!needle) return [];
  const ranges: Range[] = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const text = (node.textContent ?? "").toLowerCase();
    for (let at = text.indexOf(needle); at !== -1; at = text.indexOf(needle, at + needle.length)) {
      const range = new Range();
      range.setStart(node, at);
      range.setEnd(node, at + needle.length);
      ranges.push(range);
    }
  }
  return ranges;
}

/** Paints every match, and the one the search is on more strongly, and brings that one into view. */
export function showMatches(ranges: Range[], current: number | Range | null): void {
  clearMatches();
  if (ranges.length === 0) return;
  CSS.highlights.set(ALL, new Highlight(...ranges));
  const range = typeof current === "number" ? ranges[current] : current;
  if (!range) return;
  CSS.highlights.set(CURRENT, new Highlight(range));
  range.startContainer.parentElement?.scrollIntoView({ block: "center" });
}

export function clearMatches(): void {
  CSS.highlights.delete(ALL);
  CSS.highlights.delete(CURRENT);
}
