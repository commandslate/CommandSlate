// What was typed into each chat's composer and not sent, and the passages
// cited into it, so switching threads and coming back loses nothing. Kept
// for the session only.
import { useSyncExternalStore } from "react";

import { MAX_QUOTES, sameQuote, type Quote } from "./quotes.ts";

const drafts = new Map<string, string>();

export const draftFor = (chatKey: string): string => drafts.get(chatKey) ?? "";

export function keepDraft(chatKey: string, text: string): void {
  if (text) drafts.set(chatKey, text);
  else drafts.delete(chatKey);
}

/** A quote waiting in a composer, under an id its chip keeps while the others come and go. */
export type DraftQuote = Quote & { id: string };

const quoted = new Map<string, readonly DraftQuote[]>();
const NONE: readonly DraftQuote[] = [];
const watching = new Set<() => void>();
let made = 0;

export const quotesFor = (chatKey: string): readonly DraftQuote[] => quoted.get(chatKey) ?? NONE;

/** Sets a chat's waiting quotes; ones with no id yet, read back out of a message, are given one. */
export function keepQuotes(chatKey: string, quotes: readonly (Quote & { id?: string })[]): void {
  if (quotes.length > 0) quoted.set(chatKey, quotes.slice(0, MAX_QUOTES).map((quote) => ({ ...quote, id: quote.id ?? `quote-${++made}` })));
  else quoted.delete(chatKey);
  for (const heard of watching) heard();
}

/** Puts [quote] last in a chat's composer. False when the composer is full; a passage cited twice is one quote. */
export function addQuote(chatKey: string, quote: Quote): boolean {
  const have = quotesFor(chatKey);
  if (have.some((each) => sameQuote(each, quote))) return true;
  if (have.length >= MAX_QUOTES) return false;
  keepQuotes(chatKey, [...have, quote]);
  return true;
}

const watch = (heard: () => void) => {
  watching.add(heard);
  return () => watching.delete(heard);
};

/** A chat's waiting quotes, redrawn when a citation elsewhere in the window adds one. */
export function useQuotes(chatKey: string): readonly DraftQuote[] {
  return useSyncExternalStore(watch, () => quotesFor(chatKey));
}
