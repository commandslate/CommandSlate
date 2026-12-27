// Where a quote is from, as a chip or a card says it.
import { l10n } from "../../l10n.ts";
import { leaf } from "../../lib/paths.ts";
import { pathWithLines, type QuoteSource } from "./quotes.ts";

/** "Reply", a page's address, `src/session.ts:12-18`, or "Diff of …"; with [short] the file's name without its folders, or the address without its scheme and query. */
export function quoteWhere(source: QuoteSource, short = false): string {
  if (source.kind === "reply") return l10n.cite.reply;
  if (source.kind === "page") return short ? source.url.replace(/^https?:\/\//, "").replace(/[?#].*$/, "").replace(/\/$/, "") : source.url;
  const where = pathWithLines(short ? { ...source, path: leaf(source.path) } : source);
  if (source.kind === "file") return where;
  return source.old ? l10n.cite.removedIn(where) : l10n.cite.diffOf(where);
}
