import { LoaderCircle, Play, Rocket, X } from "lucide-react";

import { l10n } from "../../l10n.ts";
import { Button } from "../../ui/Button.tsx";
import { IconButton } from "../../ui/IconButton.tsx";
import styles from "./ThreadProposalCard.module.scss";

/** The thread a teammate's reply proposed, in the words it gave. */
type ProposedThread = { title: string; repo?: string; branch?: string; brief: string };

/**
 * A thread a teammate proposed, above the composer: what it is called, where
 * it would work and its brief, with Start thread, Edit first and Not now.
 * While the reply still writes it (no [proposal]) it says so, with the title
 * once there is one; while [starting] it says the thread is being made.
 */
export function ThreadProposalCard(props: {
  proposal: ProposedThread | null;
  draftTitle?: string;
  starting: boolean;
  error?: string;
  onStart: () => void;
  onEdit: () => void;
  onDismiss: () => void;
}) {
  const p = props.proposal;
  const ready = p !== null && !props.starting;
  const where = p ? [p.repo, p.branch].filter(Boolean).join("  ·  ") : "";
  return (
    <div className={styles.band}>
      <section className={styles.card} data-thread-proposal={p?.title ?? "drafting"} aria-label={p?.title ?? l10n.proposal.threadDrafting}>
        <header className={styles.head}>
          {ready ? <Rocket size={15} className={styles.icon} /> : <LoaderCircle size={14} className={styles.spinner} />}
          <span className={styles.title}>{p?.title ?? props.draftTitle ?? l10n.proposal.threadDrafting}</span>
          {ready && (
            <IconButton title={l10n.proposal.notNow} data-action="proposal-dismiss" onClick={props.onDismiss}>
              <X size={14} />
            </IconButton>
          )}
        </header>
        <p className={styles.sub}>{!p ? l10n.proposal.threadWritingUp : props.starting ? l10n.proposal.threadStarting : where}</p>
        {ready && <p className={styles.body}>{p.brief}</p>}
        {props.error && !props.starting && <p className={styles.error}>{props.error}</p>}
        {ready && (
          <footer className={styles.actions}>
            <Button variant="quiet" title={l10n.proposal.threadEditTooltip} data-action="proposal-edit" onClick={props.onEdit}>
              {l10n.proposal.editFirst}
            </Button>
            <Button variant="primary" title={l10n.proposal.startThreadTooltip} data-action="proposal-start" onClick={props.onStart}>
              <Play size={13} />
              {l10n.proposal.startThread}
            </Button>
          </footer>
        )}
      </section>
    </div>
  );
}
