// The passages cited into the composer, over the box: each says where it is
// from and how it starts, takes a comment of its own, and can be taken off.
// They go with the next message.
import { FileDiff, Globe, MessageSquareQuote, X } from "lucide-react";

import { l10n } from "../../l10n.ts";
import { FileTypeMark } from "../../ui/FileTypeMark.tsx";
import type { DraftQuote } from "../_lib/drafts.ts";
import { quoteWhere } from "../_lib/quoteWords.ts";
import type { QuoteSource } from "../_lib/quotes.ts";
import styles from "./QuoteChips.module.scss";

/** A reply's speech mark, a page's globe, a diff's mark, or the file's own. */
export function QuoteMark(props: { source: QuoteSource; size?: number }) {
  const size = props.size ?? 13;
  if (props.source.kind === "reply") return <MessageSquareQuote size={size} />;
  if (props.source.kind === "page") return <Globe size={size} />;
  if (props.source.kind === "diff") return <FileDiff size={size} />;
  return <FileTypeMark name={props.source.path} size={size} />;
}

export function QuoteChips(props: {
  quotes: readonly DraftQuote[];
  onComment: (id: string, comment: string) => void;
  onRemove: (id: string) => void;
  /** Enter in a comment: the caret goes on to the message. */
  onDone?: () => void;
}) {
  if (props.quotes.length === 0) return null;
  return (
    <ul className={styles.chips} aria-label={l10n.cite.quotes}>
      {props.quotes.map((quote) => {
        const where = quoteWhere(quote.source);
        return (
          <li key={quote.id} className={styles.chip} data-quote={quote.source.kind}>
            <div className={styles.head}>
              <span className={styles.mark}>
                <QuoteMark source={quote.source} />
              </span>
              <span className={styles.where} title={where}>
                {quoteWhere(quote.source, true)}
              </span>
              <span className={styles.passage} title={quote.text}>
                {quote.text.trim().split("\n")[0]}
              </span>
              <button className={styles.remove} title={l10n.cite.remove} data-action="remove-quote" onClick={() => props.onRemove(quote.id)}>
                <X size={14} />
              </button>
            </div>
            <input
              className={styles.comment}
              value={quote.comment}
              placeholder={l10n.cite.comment}
              aria-label={l10n.cite.commentOn(where)}
              data-field="quote-comment"
              onChange={(e) => props.onComment(quote.id, e.target.value)}
              onKeyDown={(e) => {
                if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
                e.preventDefault();
                props.onDone?.();
              }}
            />
          </li>
        );
      })}
    </ul>
  );
}
