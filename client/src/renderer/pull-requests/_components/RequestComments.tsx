// What was said on one PR/MR (pr2), under its checks once the card is open:
// the conversation, each review's verdict and the comments on lines of the
// diff, oldest first, read from the host when the card opens. Folded like an
// accordion: its row says how many there are and opens them. Read-only here: a
// line comment is answered in the review. What other people wrote is drawn as
// markdown with no HTML and no remote images.
import { ChevronRight, FileCode, LoaderCircle, MessageSquare, RotateCw } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";

import type { PullRequestComment } from "../../../engine/wire.ts";
import { l10n } from "../../l10n.ts";
import { since } from "../../lib/time.ts";
import { IconButton } from "../../ui/IconButton.tsx";
import { CommentBody } from "./CommentBody.tsx";
import styles from "./RequestComments.module.scss";

export type CommentsRead = { comments?: PullRequestComment[]; error?: string };

/** How many of the latest comments show before "earlier" is asked for. */
const LATEST = 8;

type Shown = { kind: "reading" } | { kind: "read"; comments: PullRequestComment[] } | { kind: "failed"; error: string };

/** [end] sits at the right of the fold's line, so the card's footer is one line. */
export function RequestComments(props: { now: number; read: () => Promise<CommentsRead>; end?: ReactNode; onReview?: (path: string) => void }) {
  const t = l10n.pullRequests;
  const [shown, setShown] = useState<Shown>({ kind: "reading" });
  const [attempt, setAttempt] = useState(0);
  const [all, setAll] = useState(false);
  const [open, setOpen] = useState(false);
  // Read as the card opens, and again on asking: the reader is made anew on every draw of the list.
  const read = useRef(props.read);
  read.current = props.read;

  useEffect(() => {
    let live = true;
    setShown({ kind: "reading" });
    read.current().then(
      (got) => live && setShown(got.error !== undefined ? { kind: "failed", error: got.error } : { kind: "read", comments: got.comments ?? [] }),
      (e: unknown) => live && setShown({ kind: "failed", error: e instanceof Error ? e.message : String(e) }),
    );
    return () => {
      live = false;
    };
  }, [attempt]);

  const count = shown.kind === "read" ? shown.comments.length : null;
  // The latest few, as a conversation's end is what is being read; the rest on asking.
  const hidden = all || count === null ? 0 : Math.max(0, count - LATEST);
  const opens = count !== null && count > 0;
  const label = shown.kind === "reading" ? t.readingComments : count === null ? t.comments : count === 0 ? t.noComments : t.commentsCount(count);
  return (
    <section className={styles.comments} data-pr-comments={shown.kind} data-open={open && opens} aria-label={t.comments}>
      <div className={styles.head}>
        <button className={styles.toggle} aria-expanded={open && opens} disabled={!opens} data-action="toggle-pr-comments" onClick={() => setOpen(!open)}>
          {opens ? <ChevronRight size={12} className={styles.chevron} /> : shown.kind === "reading" ? <LoaderCircle size={12} className={styles.spin} /> : <MessageSquare size={12} />}
          <span>{label}</span>
        </button>
        {shown.kind !== "reading" && (
          <IconButton title={t.commentsAgain} aria-label={t.commentsAgain} data-action="read-pr-comments" onClick={() => setAttempt((n) => n + 1)}>
            <RotateCw size={11} />
          </IconButton>
        )}
        {props.end && <span className={styles.end}>{props.end}</span>}
      </div>
      {shown.kind === "failed" && <div className={styles.note}>{t.commentsUnreadable(shown.error)}</div>}
      {shown.kind === "read" && opens && (
        <div className={styles.fold}>
          <div className={styles.folded} inert={!open}>
            {hidden > 0 && (
              <button className={styles.earlier} data-action="comments-earlier" onClick={() => setAll(true)}>
                {t.commentsEarlier(hidden)}
              </button>
            )}
            <ol className={styles.list}>
              {shown.comments.slice(hidden).map((c, i) => (
                <Comment key={`${c.at}-${hidden + i}`} comment={c} now={props.now} onReview={props.onReview} />
              ))}
            </ol>
          </div>
        </div>
      )}
    </section>
  );
}

function Comment(props: { comment: PullRequestComment; now: number; onReview?: (path: string) => void }) {
  const { comment: c } = props;
  const t = l10n.pullRequests;
  const at = Date.parse(c.at);
  const ago = Number.isNaN(at) ? null : since(at, props.now);
  return (
    <li className={styles.comment} data-pr-comment={c.kind}>
      <div className={styles.meta}>
        <span className={styles.author}>{c.author}</span>
        {c.verdict && c.verdict !== "commented" && (
          <span className={styles.verdict} data-verdict={c.verdict}>
            {t.verdict[c.verdict as keyof typeof t.verdict] ?? c.verdict}
          </span>
        )}
        {c.resolved !== undefined && <span className={styles.resolved}>{c.resolved ? t.resolved : t.unresolved}</span>}
        {ago && (
          <time className={styles.when} dateTime={c.at} title={c.at}>
            {l10n.ago(ago.unit, ago.count)}
          </time>
        )}
      </div>
      {c.path && (
        <div className={styles.where}>
          <FileCode size={11} />
          <span>{c.line === undefined ? c.path : `${c.path}:${c.line}`}</span>
          {props.onReview && (
            <button className={styles.earlier} data-action="review-comment" onClick={() => props.onReview?.(c.path!)}>
              {t.reviewing.openAt}
            </button>
          )}
        </div>
      )}
      {c.body && <CommentBody text={c.body} />}
    </li>
  );
}
