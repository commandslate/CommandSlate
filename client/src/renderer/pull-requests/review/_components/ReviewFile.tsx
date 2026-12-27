import { ChevronRight, LoaderCircle } from "lucide-react";
import { memo, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";

import type { PullRequestReplyDraft, PullRequestFile, PullRequestThread } from "../../../../engine/wire.ts";
import { l10n } from "../../../l10n.ts";
import { ChangeLetter } from "../../../turn-diffs/_components/ChangeLetter.tsx";
import type { DiffLine } from "../../../turn-diffs/_lib/patch.ts";
import { Button } from "../../../ui/Button.tsx";
import { ChangeCount } from "../../../ui/ChangeCount.tsx";
import { Checkbox } from "../../../ui/Checkbox.tsx";
import { Note, Refusal } from "../../../ui/Text.tsx";
import { rowAt, rowsOf } from "../_lib/rows.ts";
import type { DraftComment, Patch } from "../_lib/useReview.ts";
import { DraftNote } from "./DraftNote.tsx";
import styles from "./ReviewFile.module.scss";
import { ReviewLines } from "./ReviewLines.tsx";
import { ReviewThread } from "./ReviewThread.tsx";

/** What a file's comments and conversations can do; the same object for every file and draw. */
export type FileActions = {
  toggle: (path: string, open: boolean) => void;
  view: (file: PullRequestFile, viewed: boolean) => void;
  load: (path: string) => void;
  start: (path: string, run: DiffLine[]) => void;
  edit: (comment: DraftComment) => void;
  text: (comment: DraftComment, body: string) => void;
  keep: (id: string) => void;
  cancel: (id: string) => void;
  remove: (id: string) => void;
  reply: (discussion: string, body: string) => void;
  sendReply: (discussion: string) => void;
};

/** One changed file of a review: its row, and once open its lines with the comments and conversations on them. */
export const ReviewFile = memo(function ReviewFile(props: {
  file: PullRequestFile;
  host: "github" | "gitlab";
  loaded?: Patch;
  open: boolean;
  comments: DraftComment[];
  /** The ids of the comments whose words are being written. */
  editing: ReadonlySet<string>;
  threads: PullRequestThread[];
  replies: PullRequestReplyDraft[];
  viewer: string;
  canSubmit: boolean;
  /** What is being posted: the review, a conversation's id, or nothing. */
  posting: string | null;
  now: number;
  on: FileActions;
}) {
  const { file, comments, threads, on } = props;
  const t = l10n.pullRequests.reviewing;
  const patch = props.loaded?.patch ?? file.patch;
  const rows = useMemo(() => (patch && props.open ? rowsOf(file.path, patch) : []), [patch, props.open, file.path]);
  const section = useRef<HTMLElement>(null);
  const near = useNear(section, props.open);

  const note = (c: DraftComment) => (
    <DraftNote
      key={c.id}
      comment={c}
      editing={props.editing.has(c.id)}
      disabled={props.posting !== null}
      onEdit={() => on.edit(c)}
      onText={(body) => on.text(c, body)}
      onKeep={() => on.keep(c.id)}
      onCancel={() => on.cancel(c.id)}
      onRemove={() => on.remove(c.id)}
    />
  );
  const talk = (thread: PullRequestThread) => (
    <ReviewThread
      // Drawn anew once an answer is on it, so its box is empty and closed again.
      key={`${thread.discussion}-${thread.comments.length}`}
      thread={thread}
      now={props.now}
      viewer={props.viewer}
      reply={props.replies.find((r) => r.discussion === thread.discussion)?.body ?? ""}
      onReply={props.canSubmit ? (body) => on.reply(thread.discussion, body) : null}
      onSend={() => on.sendReply(thread.discussion)}
      sending={props.posting === thread.discussion}
      disabled={props.posting !== null}
    />
  );

  const under = new Map<number, ReactNode[]>();
  const loose: ReactNode[] = [];
  const place = (at: number, what: ReactNode) => (at < 0 ? loose.push(what) : under.set(at, [...(under.get(at) ?? []), what]));
  if (props.open) {
    for (const thread of threads) place(thread.outdated || thread.line === undefined ? -1 : rowAt(rows, thread.side, thread.line), talk(thread));
    for (const c of comments) place(rowAt(rows, c.side, c.line), note(c));
  }

  return (
    <section ref={section} className={styles.file} data-review-file={file.path} data-viewed={file.viewed} data-open={props.open || undefined}>
      <div className={styles.head}>
        <button className={styles.toggle} aria-expanded={props.open} aria-label={t.toggleFile(file.path)} data-action="toggle-review-file" onClick={() => on.toggle(file.path, !props.open)}>
          <ChevronRight size={14} className={styles.chevron} />
          <ChangeLetter change={file.change} />
          <span className={styles.path} title={file.oldPath ? t.renamedFrom(file.oldPath) : file.path}>
            {/* The end of a long path names the file, so its start is what is cut. */}
            <bdi>{file.path}</bdi>
          </span>
        </button>
        {comments.length > 0 && <span className={styles.chip}>{l10n.diffCommentCount(comments.length)}</span>}
        {file.viewed === "changed" && <span className={styles.chip}>{t.changedSince}</span>}
        <ChangeCount added={file.added} removed={file.removed} />
        <Checkbox checked={file.viewed === "viewed"} title={t.viewedHint[props.host]} data-action="mark-viewed" onChange={(viewed) => on.view(file, viewed)}>
          {t.viewed}
        </Checkbox>
      </div>
      {props.open && (
        <>
          {file.oldPath && <Note>{t.renamedFrom(file.oldPath)}</Note>}
          {loose.length > 0 && <div className={styles.loose}>{loose}</div>}
          {!patch &&
            (file.withheld ? (
              <div className={styles.withheld}>
                {props.loaded?.error ? <Refusal>{props.loaded.error}</Refusal> : <Note>{props.loaded?.patch === "" ? t.noLines : t.withheld}</Note>}
                {props.loaded?.patch !== "" && (
                  <Button disabled={props.loaded?.loading} data-action="load-file" onClick={() => on.load(file.path)}>
                    {props.loaded?.loading && <LoaderCircle size={14} className={styles.spin} />}
                    {props.loaded?.loading ? t.loadingFile : t.loadFile}
                  </Button>
                )}
              </div>
            ) : (
              <Note>{file.change === "renamed" ? t.renamedOnly : t.noLines}</Note>
            ))}
          {rows.length > 0 &&
            (near ? (
              <ReviewLines path={file.path} rows={rows} under={under} onStart={props.posting === null ? (run) => on.start(file.path, run) : null} />
            ) : (
              <div className={styles.waiting} style={{ "--rows": Math.min(rows.length, 1500) } as CSSProperties} />
            ))}
          {props.loaded?.cut && <Note>{t.cut}</Note>}
        </>
      )}
    </section>
  );
});

/** Whether [ref] has come near the view: a long review draws only the files read so far. */
function useNear(ref: { current: HTMLElement | null }, watch: boolean): boolean {
  const [near, setNear] = useState(false);
  useEffect(() => {
    if (!watch || near || !ref.current) return;
    const seen = new IntersectionObserver((entries) => entries.some((e) => e.isIntersecting) && setNear(true), { rootMargin: "800px 0px" });
    seen.observe(ref.current);
    return () => seen.disconnect();
  }, [ref, watch, near]);
  return near;
}
