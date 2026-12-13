import { CircleCheckBig, LoaderCircle, UserSearch } from "lucide-react";

import type { ChatToolCard } from "../../../engine/wire.ts";
import { l10n } from "../../l10n.ts";
import { Markdown } from "./Markdown.tsx";
import styles from "./ToolCard.module.scss";

type Review = NonNullable<ChatToolCard["review"]>;

const t = () => l10n.toolCards;

/** Where the ticket went, from the answer. */
function outcomeOf(review: Review): string {
  const key = review.ticket ?? "";
  const at = review.ticketStatus ?? "";
  switch (review.status) {
    case "ok":
      return review.moved ? t().readyMoved(key, at) : t().readyStays(key, at);
    case "ruleOff":
      return t().readyRuleOff;
    case "noSuchStatus":
      return t().readyNoStatus;
    case "notConnected":
      return t().readyNotConnected;
    default:
      return t().readyFailed;
  }
}

/**
 * A thread agent's ticket_ready_for_review:
 * ready for review, or needs you to test it; where the ticket went; the
 * agent's summary and how to test it. While the signal goes, its line says
 * the ticket is being marked.
 */
export function ReviewCard(props: { card: ChatToolCard }) {
  const review: Review = props.card.review ?? {};
  const running = props.card.running === true;
  const needsYou = review.needsYou === true;
  return (
    <div className={styles.frame} data-item="tool-card" data-card="readyForReview" data-running={running || undefined}>
      <div className={styles.card} data-tone={needsYou ? "waiting" : undefined}>
        <div className={styles.head}>
          <span className={styles.tile}>
            {running ? <LoaderCircle size={13} className={styles.spinner} /> : needsYou ? <UserSearch size={16} /> : <CircleCheckBig size={16} />}
          </span>
          <span className={styles.titles}>
            <span className={styles.title}>{needsYou ? t().readyNeedsYou : t().readyForReview}</span>
            <span className={`${styles.meta} ${styles.metaClamp}`}>{running ? t().readySending : outcomeOf(review)}</span>
          </span>
        </div>
        {review.summary && <Markdown text={review.summary} />}
        {review.howToTest && (
          <div className={styles.section}>
            <span className={styles.label}>{t().readyHowToTest}</span>
            <Markdown text={review.howToTest} />
          </div>
        )}
      </div>
    </div>
  );
}
