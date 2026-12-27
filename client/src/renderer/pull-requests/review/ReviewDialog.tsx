// Reviewing one PR/MR without leaving the app (prr1): its files with their
// lines, the conversations on them, and the operator's draft, which the
// engine keeps from the first word on. Nothing is posted but by a click on
// Submit review or on a reply's button.
import { ExternalLink, LoaderCircle, RefreshCw } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";

import type { PullRequestFile } from "../../../engine/wire.ts";
import { opensInBrowser, openPage } from "../../ci/ci.ts";
import { l10n } from "../../l10n.ts";
import type { PullRequestScope } from "../../store.ts";
import { ChangeLetter } from "../../turn-diffs/_components/ChangeLetter.tsx";
import type { DiffLine } from "../../turn-diffs/_lib/patch.ts";
import { Button } from "../../ui/Button.tsx";
import { Confirm } from "../../ui/Confirm.tsx";
import { Dialog } from "../../ui/Dialog.tsx";
import { IconButton } from "../../ui/IconButton.tsx";
import { Progress } from "../../ui/Progress.tsx";
import { Note, Refusal } from "../../ui/Text.tsx";
import { ReviewFile, type FileActions } from "./_components/ReviewFile.tsx";
import { ReviewSubmit } from "./_components/ReviewSubmit.tsx";
import { StrayDrafts } from "./_components/StrayDrafts.tsx";
import { numberOf, sideOf } from "./_lib/rows.ts";
import { useReview, type DraftComment, type Said } from "./_lib/useReview.ts";
import styles from "./ReviewDialog.module.scss";

/** A file with more changed lines than this starts folded, as generated ones have. */
const FOLD_OVER = 400;
const NONE: never[] = [];

/** [all] by file, keeping a file's list as it was while nothing in it changed. */
function useByPath<T extends { path: string }>(all: readonly T[]): ReadonlyMap<string, T[]> {
  const was = useRef<ReadonlyMap<string, T[]>>(new Map());
  return useMemo(() => {
    const next = new Map<string, T[]>();
    for (const one of all) next.set(one.path, [...(next.get(one.path) ?? []), one]);
    for (const [path, list] of next) {
      const before = was.current.get(path);
      if (before?.length === list.length && before.every((b, i) => b === list[i])) next.set(path, before);
    }
    return (was.current = next);
  }, [all]);
}

function saidText(said: Said): string {
  const t = l10n.pullRequests.reviewing;
  const why = said.why ?? "";
  switch (said.kind) {
    case "refused":
      return t.refused(why);
    case "viewed":
      return t.viewedFailed(why);
    case "sentNotApproved":
      return t.sentNotApproved(why);
    default:
      return t[said.kind];
  }
}

export function ReviewDialog(props: {
  scopeKey: string;
  scope: PullRequestScope;
  repo: string;
  number: number;
  /** "#7" or "!7", and its title, until the host has answered. */
  reference: string;
  title: string;
  /** The file to open on. */
  at?: string;
  now: number;
  onClose: () => void;
}) {
  const t = l10n.pullRequests.reviewing;
  const r = useReview(props.scopeKey, props.scope, props.repo, props.number);
  const { review, draft, said } = r;
  // Files opened or folded by hand; the rest go by their size and whether they were viewed.
  const [folds, setFolds] = useState<ReadonlyMap<string, boolean>>(new Map());
  // The comments being written, each with how it was when it was opened: null for a new one.
  const [writing, setWriting] = useState<ReadonlyMap<string, { was: DraftComment | null; now: DraftComment }>>(new Map());
  const [leaving, setLeaving] = useState(false);
  const files = useRef<HTMLDivElement>(null);

  const drop = (id: string) => setWriting((all) => new Map([...all].filter(([other]) => other !== id)));
  const doing: FileActions = {
    toggle: (path, open) => setFolds((all) => new Map(all).set(path, open)),
    view: (file, viewed) => {
      setFolds((all) => new Map(all).set(file.path, !viewed));
      void r.setViewed(file.path, file.sign, viewed);
    },
    load: (path) => void r.loadFile(path),
    start: (path, run: DiffLine[]) => {
      const now: DraftComment = {
        id: crypto.randomUUID(),
        path,
        side: sideOf(run[0]!),
        startLine: numberOf(run[0]!),
        line: numberOf(run.at(-1)!),
        code: run.map((l) => l.text),
        body: "",
        fits: true,
      };
      setWriting((all) => new Map(all).set(now.id, { was: null, now }));
    },
    edit: (comment) => setWriting((all) => new Map(all).set(comment.id, { was: comment, now: comment })),
    text: (comment, body) => {
      const next = { ...comment, body };
      setWriting((all) => (all.has(comment.id) ? new Map(all).set(comment.id, { ...all.get(comment.id)!, now: next }) : all));
      // The engine keeps no empty comment: one emptied while it is written goes back to how it was.
      const was = writing.get(comment.id)?.was;
      r.change(body.trim() ? { put: next } : was ? { put: was } : { remove: comment.id });
    },
    keep: (id) => drop(id),
    cancel: (id) => {
      const was = writing.get(id)?.was;
      r.change(was ? { put: was } : { remove: id }, true);
      drop(id);
    },
    remove: (id) => r.change({ remove: id }, true),
    reply: (discussion, body) => r.change({ reply: { discussion, body } }),
    sendReply: (discussion) => void r.reply(discussion),
  };
  // One object for every draw, so a file is drawn again only for its own changes.
  const latest = useRef(doing);
  latest.current = doing;
  const on = useMemo(() => {
    const call = (name: keyof FileActions) => (...args: unknown[]) => (latest.current[name] as (...a: unknown[]) => void)(...args);
    return Object.fromEntries((Object.keys(doing) as (keyof FileActions)[]).map((name) => [name, call(name)])) as unknown as FileActions;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const paths = useMemo(() => new Set(review?.files.map((f) => f.path)), [review]);
  const kept = draft?.comments ?? NONE;
  const { shown, stray } = useMemo(() => {
    const now = [...kept.map((c) => writing.get(c.id)?.now ?? c), ...[...writing.values()].filter((w) => !kept.some((c) => c.id === w.now.id)).map((w) => w.now)];
    const fits = (c: DraftComment) => c.fits && paths.has(c.path);
    return { shown: now.filter(fits), stray: now.filter((c) => !fits(c)) };
  }, [kept, writing, paths]);
  const comments = useByPath(shown);
  const threads = useByPath(review?.threads ?? NONE);
  const editing = useMemo(() => new Set(writing.keys()), [writing]);
  const strayReplies = (draft?.replies ?? NONE).filter((reply) => !review?.threads.some((thread) => thread.discussion === reply.discussion));

  const isOpen = (f: PullRequestFile) => folds.get(f.path) ?? (f.viewed !== "viewed" && f.added + f.removed <= FOLD_OVER);
  const goTo = (path: string) => {
    setFolds((all) => new Map(all).set(path, true));
    files.current?.querySelector(`[data-review-file="${CSS.escape(path)}"]`)?.scrollIntoView({ block: "start" });
  };
  const at = props.at;
  const arrived = useRef(false);
  useEffect(() => {
    if (!review || !at || arrived.current) return;
    arrived.current = true;
    goTo(at);
  }, [review, at]);

  const viewed = review?.files.filter((f) => f.viewed === "viewed").length ?? 0;
  const total = review?.files.length ?? 0;
  const held = !review?.canSubmit
    ? t.elsewhere
    : r.unsaved !== null
      ? t.unsaved(r.unsaved)
      : draft?.sending
        ? t.unknown
        : editing.size > 0
          ? t.finishEditing
          : r.reading || r.posting !== null
            ? t.reading
            : null;
  const close = () => {
    if (r.unsaved === null) props.onClose();
    else setLeaving(true);
  };
  const goodNews = said?.kind === "sent" || said?.kind === "replySent";
  const readAgain = (label: string) => (
    <Button disabled={r.reading} data-action="load-new" onClick={() => void r.read()}>
      {label}
    </Button>
  );

  return (
    <Dialog
      full
      title={t.title(props.reference, review?.title ?? props.title)}
      onClose={close}
      className={styles.dialog}
      actions={
        <>
          {review && (
            <span className={styles.progress} data-review-progress={`${viewed}/${total}`}>
              {l10n.viewedOf(viewed, total)}
              <span className={styles.bar}>
                <Progress fraction={total === 0 ? 1 : viewed / total} label={l10n.viewedOf(viewed, total)} />
              </span>
            </span>
          )}
          {review && opensInBrowser(review.url) && (
            <IconButton title={l10n.pullRequests.openRequest} data-action="open-pr" onClick={() => openPage(review.url)}>
              <ExternalLink size={14} />
            </IconButton>
          )}
          <IconButton title={t.again} disabled={r.reading || r.posting !== null} data-action="read-review" onClick={() => void r.read()}>
            <RefreshCw size={14} className={r.reading ? styles.spin : undefined} />
          </IconButton>
          <Button onClick={close} data-action="close-review">
            {l10n.close}
          </Button>
        </>
      }
    >
      {r.failed !== null && (
        <div className={styles.said} data-review-said="unreadable">
          <Refusal>{t.unreadable(r.failed)}</Refusal>
          <span>{t.draftSafe}</span>
          {readAgain(t.again)}
        </div>
      )}
      {r.unsaved !== null && (
        <div className={styles.said} data-review-said="unsaved">
          <Refusal>{t.unsaved(r.unsaved)}</Refusal>
          <Button data-action="save-again" onClick={() => void r.saveAgain()}>
            {t.saveAgain}
          </Button>
        </div>
      )}
      {(said || draft?.sending) && (
        <div className={styles.said} role="status" data-review-said={said?.kind ?? "unknown"}>
          {goodNews ? <span>{saidText(said!)}</span> : <Refusal>{said ? saidText(said) : t.unknown}</Refusal>}
          {said?.kind === "moved" && readAgain(t.loadNew)}
          {(said ? said.kind === "unknown" : true) && readAgain(t.again)}
        </div>
      )}
      {!review && r.failed === null && (
        <div className={styles.reading}>
          <LoaderCircle size={14} className={styles.spin} />
          {t.reading}
        </div>
      )}
      {review && draft && (
        <div className={styles.body}>
          <aside className={styles.side}>
            <nav className={styles.list} aria-label={t.files}>
              {review.files.map((f) => (
                <button key={f.path} className={styles.entry} data-viewed={f.viewed} data-go={f.path} title={f.path} onClick={() => goTo(f.path)}>
                  <ChangeLetter change={f.change} />
                  <span className={styles.name}>
                    <bdi>{f.path}</bdi>
                  </span>
                  {(comments.get(f.path)?.length ?? 0) > 0 && <span className={styles.count}>{comments.get(f.path)!.length}</span>}
                </button>
              ))}
            </nav>
            <ReviewSubmit
              host={review.host}
              viewer={review.viewer}
              verdicts={review.verdicts}
              summary={draft.summary}
              comments={shown.length}
              onSummary={(summary) => r.change({ summary })}
              onSubmit={(verdict) => void r.submit(verdict)}
              submitting={r.posting === "review"}
              held={held}
            />
          </aside>
          <div className={styles.files} ref={files} data-review-files>
            <StrayDrafts
              comments={stray}
              replies={strayReplies}
              disabled={r.posting !== null}
              onRemove={(id) => (drop(id), r.change({ remove: id }, true))}
              onToSummary={(c) => {
                const words = `${c.path}:${c.startLine}\n${c.body}`;
                r.change({ summary: draft.summary.trim() ? `${draft.summary.trimEnd()}\n\n${words}` : words }, true);
                r.change({ remove: c.id }, true);
                drop(c.id);
              }}
              onRemoveReply={(discussion) => r.change({ reply: { discussion, body: "" } }, true)}
            />
            {review.files.length === 0 && <Note>{t.noFiles}</Note>}
            {review.files.map((f) => (
              <ReviewFile
                key={f.path}
                file={f}
                host={review.host}
                loaded={r.patches.get(f.path)}
                open={isOpen(f)}
                comments={comments.get(f.path) ?? NONE}
                editing={editing}
                threads={threads.get(f.path) ?? NONE}
                replies={draft.replies}
                viewer={review.viewer}
                canSubmit={review.canSubmit}
                posting={r.posting}
                now={props.now}
                on={on}
              />
            ))}
          </div>
        </div>
      )}
      {leaving && (
        <Confirm title={t.closeUnsaved} body={t.closeUnsavedBody} action={t.closeAnyway} danger onConfirm={async () => props.onClose()} onClose={() => setLeaving(false)} />
      )}
    </Dialog>
  );
}
