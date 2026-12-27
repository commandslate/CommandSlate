import { useState } from "react";

import type { PullRequestThread } from "../../../../engine/wire.ts";
import { l10n } from "../../../l10n.ts";
import { since } from "../../../lib/time.ts";
import { Button } from "../../../ui/Button.tsx";
import { CommentBody } from "../../_components/CommentBody.tsx";
import { Writing } from "./DraftNote.tsx";
import styles from "./ReviewThread.module.scss";

/** A conversation already on the pull request, and the operator's reply to it. A resolved one starts folded. */
export function ReviewThread(props: {
  thread: PullRequestThread;
  now: number;
  viewer: string;
  /** The reply kept so far; none starts closed. */
  reply: string;
  /** Null where nothing can be posted from. */
  onReply: ((body: string) => void) | null;
  onSend: () => void;
  sending: boolean;
  disabled: boolean;
}) {
  const { thread } = props;
  const t = l10n.pullRequests;
  const r = t.reviewing;
  const [writing, setWriting] = useState(props.reply !== "");
  const [first, ...rest] = thread.comments;
  return (
    <details className={styles.thread} open={!thread.resolved || props.reply !== ""} data-review-thread={thread.discussion}>
      <summary className={styles.head}>
        <span className={styles.author}>{first?.author}</span>
        {thread.line !== undefined && <span className={styles.quiet}>{thread.side === "old" ? l10n.diffOldLine(thread.line) : l10n.diffLine(thread.line)}</span>}
        <span className={styles.chips}>
          {thread.outdated && <span className={styles.chip}>{r.outdated}</span>}
          <span className={styles.chip}>{thread.resolved ? t.resolved : t.unresolved}</span>
        </span>
      </summary>
      <div className={styles.talk}>
        {first && <CommentBody text={first.body} />}
        {rest.map((c, i) => {
          const ago = since(Date.parse(c.at) || props.now, props.now);
          return (
            <div key={`${c.at}-${i}`} className={styles.answer}>
              <div className={styles.meta}>
                <span className={styles.author}>{c.author}</span>
                {ago && <time dateTime={c.at}>{l10n.ago(ago.unit, ago.count)}</time>}
              </div>
              <CommentBody text={c.body} />
            </div>
          );
        })}
        {props.onReply && thread.canReply && !writing && (
          <Button variant="quiet" className={styles.open} data-action="write-reply" onClick={() => setWriting(true)}>
            {r.reply}
          </Button>
        )}
        {props.onReply && writing && (
          <Writing
            field="reply"
            text={props.reply}
            placeholder={r.replyPlaceholder}
            disabled={props.sending}
            onText={props.onReply}
            onEscape={() => setWriting(props.reply !== "")}
          >
            <Button
              data-action="cancel-reply"
              disabled={props.sending}
              onClick={() => {
                props.onReply?.("");
                setWriting(false);
              }}
            >
              {l10n.cancel}
            </Button>
            <Button variant="primary" disabled={props.disabled || !props.reply.trim()} data-action="send-reply" onClick={props.onSend}>
              {props.sending ? r.replying : r.sendReply(props.viewer)}
            </Button>
          </Writing>
        )}
      </div>
    </details>
  );
}
