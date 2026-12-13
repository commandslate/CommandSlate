// Where a quote is from, as a chip or a card says it.
import { l10n } from "../../l10n.ts";
import { leaf } from "../../lib/paths.ts";
import { pathWithLines, type QuoteSource } from "./quotes.ts";

/** "Reply", `src/session.ts:12-18`, or "Diff of …"; with [short] the file's name without its folders. */
export function quoteWhere(source: QuoteSource, short = false): string {
  if (source.kind === "reply") return l10n.cite.reply;
  const where = pathWithLines(short ? { ...source, path: leaf(source.path) } : source);
  if (source.kind === "file") return where;
  return source.old ? l10n.cite.removedIn(where) : l10n.cite.diffOf(where);
}
