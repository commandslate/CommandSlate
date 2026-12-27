// The quotes a sent message carried, one card each under its bubble: where
// the passage is from, the passage, and the operator's comment on it.
import { highlighted } from "../../ui/Code.tsx";
import { useHighlighter } from "../../ui/highlighter.ts";
import { l10n } from "../../l10n.ts";
import { quoteWhere } from "../_lib/quoteWords.ts";
import type { Quote } from "../_lib/quotes.ts";
import { FileLink } from "./FileLink.tsx";
import { QuoteMark } from "./QuoteChips.tsx";
import styles from "./QuoteCards.module.scss";

const CHANGE: Record<string, string> = { "+": "added", "-": "removed" };

/** The passage as its source shows it: a reply's words, a file's code coloured, a diff's lines washed. */
function Passage(props: { quote: Quote }) {
  const { source, text } = props.quote;
  // A file's lines colour once the highlighter loads; reading it redraws them then.
  useHighlighter();
  if (source.kind === "reply") return <div className={styles.words}>{text}</div>;
  if (source.kind === "page") return <pre className={styles.code}>{text}</pre>;
  if (source.kind === "file") return <pre className={styles.code}>{highlighted(source.path, text)}</pre>;
  return (
    <pre className={styles.code}>
      {text.split("\n").map((line, index) => (
        <span key={index} className={styles.line} data-change={CHANGE[line[0] ?? ""]}>
          {line || " "}
        </span>
      ))}
    </pre>
  );
}

export function QuoteCards(props: { quotes: readonly Quote[] }) {
  if (props.quotes.length === 0) return null;
  return (
    <ul className={styles.cards} aria-label={l10n.cite.quotes}>
      {props.quotes.map((quote, index) => {
        const { source } = quote;
        return (
          <li key={index} className={styles.card} data-quote={source.kind}>
            <div className={styles.head}>
              {source.kind === "reply" || source.kind === "page" ? (
                <>
                  <QuoteMark source={source} />
                  <span>{quoteWhere(source)}</span>
                </>
              ) : (
                // Opens the file at the first line quoted, where the chat sits beside an Explorer.
                <FileLink file={{ path: source.path, line: source.from }}>{quoteWhere(source)}</FileLink>
              )}
            </div>
            <Passage quote={quote} />
            {quote.comment && <div className={styles.comment}>{quote.comment}</div>}
          </li>
        );
      })}
    </ul>
  );
}
