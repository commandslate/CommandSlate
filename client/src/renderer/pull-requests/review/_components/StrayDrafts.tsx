import type { PullRequestReplyDraft } from "../../../../engine/wire.ts";
import { l10n } from "../../../l10n.ts";
import { Button } from "../../../ui/Button.tsx";
import type { DraftComment } from "../_lib/useReview.ts";
import styles from "./StrayDrafts.module.scss";

/** What was written on lines a push took away: shown whole, never sent as it is and never dropped. */
export function StrayDrafts(props: {
  comments: DraftComment[];
  replies: PullRequestReplyDraft[];
  disabled: boolean;
  onRemove: (id: string) => void;
  onToSummary: (comment: DraftComment) => void;
  onRemoveReply: (discussion: string) => void;
}) {
  const t = l10n.pullRequests.reviewing;
  if (props.comments.length + props.replies.length === 0) return null;
  return (
    <section className={styles.stray} data-stray-drafts={props.comments.length}>
      {props.comments.length > 0 && (
        <>
          <h3 className={styles.title}>{t.strayTitle(props.comments.length)}</h3>
          <p className={styles.words}>{t.strayBody}</p>
        </>
      )}
      {props.comments.map((c) => (
        <div key={c.id} className={styles.one} data-stray={c.id}>
          <span className={styles.where}>
            {c.path}:{c.startLine}
          </span>
          <pre className={styles.code}>{c.code.join("\n")}</pre>
          <div className={styles.body}>{c.body}</div>
          <div className={styles.actions}>
            <Button disabled={props.disabled} data-action="stray-to-summary" onClick={() => props.onToSummary(c)}>
              {t.toSummary}
            </Button>
            <Button variant="quiet" disabled={props.disabled} data-action="stray-remove" onClick={() => props.onRemove(c.id)}>
              {t.remove}
            </Button>
          </div>
        </div>
      ))}
      {props.replies.map((r) => (
        <div key={r.discussion} className={styles.one} data-stray-reply={r.discussion}>
          <span className={styles.words}>{t.strayReply}</span>
          <div className={styles.body}>{r.body}</div>
          <div className={styles.actions}>
            <Button variant="quiet" disabled={props.disabled} onClick={() => props.onRemoveReply(r.discussion)}>
              {t.remove}
            </Button>
          </div>
        </div>
      ))}
    </section>
  );
}
