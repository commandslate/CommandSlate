// The thread's standing brief as the transcript's first item: the prose every agent on the thread is briefed
// with, its attached files, and the ticket it works. Open while the
// conversation is empty, folded to its first line once it is not, so a long
// brief never pushes the conversation off screen; the operator's first
// toggle pins it. It scrolls away with the history.
import { ChevronDown, Pin, Ticket } from "lucide-react";
import { useState } from "react";

import type { ThreadContext } from "../../../engine/wire.ts";
import { l10n } from "../../l10n.ts";
import { Eyebrow } from "../../ui/Eyebrow.tsx";
import { IconButton } from "../../ui/IconButton.tsx";
import { openCardLink } from "../_lib/toolCards.ts";
import { FileChips } from "./FileChips.tsx";
import { Markdown } from "./Markdown.tsx";
import styles from "./ThreadContextCard.module.scss";

const t = () => l10n.toolCards;

export function ThreadContextCard(props: { context: ThreadContext; conversationIsEmpty: boolean }) {
  const { context: brief, conversationIsEmpty } = props;
  // Null until the operator chooses; after that a filling conversation does not close it under them.
  const [pinned, setPinned] = useState<boolean | null>(null);
  const expanded = pinned ?? conversationIsEmpty;
  const attachments = brief.attachments ?? [];
  const hasBody = brief.context.length > 0 || attachments.length > 0;
  const toggle = () => setPinned(!expanded);
  return (
    <section className={styles.card} data-item="thread-context" data-expanded={expanded || undefined}>
      <div className={styles.head}>
        <button
          type="button"
          className={styles.lead}
          aria-label={expanded ? t().contextCollapse : t().contextExpand}
          aria-expanded={hasBody ? expanded : undefined}
          disabled={!hasBody}
          onClick={toggle}
        >
          <Pin size={13} className={styles.pin} />
          <Eyebrow>{hasBody ? t().contextTitle : t().contextTicket}</Eyebrow>
        </button>
        {brief.ticket && <TicketChip ticket={brief.ticket} url={brief.ticketUrl} />}
        {/* A shut card summarises what it hides, or nobody opens it. */}
        {!expanded && brief.summary ? (
          <button type="button" className={styles.summary} tabIndex={-1} onClick={toggle}>
            {brief.summary}
          </button>
        ) : (
          <span className={styles.grow} />
        )}
        {hasBody && (
          <IconButton aria-label={expanded ? t().contextCollapse : t().contextExpand} aria-expanded={expanded} className={styles.chevron} data-action="thread-context-toggle" onClick={toggle}>
            <ChevronDown size={14} />
          </IconButton>
        )}
      </div>
      {expanded && brief.context && (
        <div className={styles.body}>
          <Markdown text={brief.context} />
        </div>
      )}
      {expanded && attachments.length > 0 && <FileChips files={attachments} />}
    </section>
  );
}

/** The ticket's key, opening the ticket when there is a link to it. */
function TicketChip(props: { ticket: string; url?: string }) {
  const { ticket, url } = props;
  const label = (
    <>
      <Ticket size={13} className={styles.pin} />
      <span>{ticket}</span>
    </>
  );
  if (!url) return <span className={styles.ticket}>{label}</span>;
  return (
    <button type="button" className={styles.ticket} data-link title={t().contextOpen(ticket)} aria-label={t().contextOpenTicket(ticket)} data-action="thread-context-ticket" onClick={() => openCardLink(url)}>
      {label}
    </button>
  );
}
