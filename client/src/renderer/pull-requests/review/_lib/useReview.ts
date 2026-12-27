// One pull request's review on screen (prr1): what the host answered, and the
// operator's draft, which the engine keeps. Every change to the draft shows
// at once and is saved a moment later, one after another; a submit waits for
// them and names the rev and commit that were on screen, so the engine posts
// it only as it was seen, and once.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import type { PullRequestDraft, PullRequestDraftComment, PullRequestReview, PullRequestVerdict } from "../../../../engine/wire.ts";
import { requestReviewer, type DraftChange, type PullRequestScope } from "../../../store.ts";

/** How long typing rests before it is saved. */
const SAVE_AFTER_MS = 400;

export type Patch = { patch?: string; cut?: boolean; error?: string; loading?: boolean };
export type Said = { kind: "sent" | "replySent" | "sentNotApproved" | "moved" | "draftMoved" | "busy" | "unknown" | "refused" | "viewed"; why?: string };

const messageOf = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** What a change is about: a later one about the same replaces it before it is saved. */
const aboutOf = (c: DraftChange) =>
  c.put ? `comment ${c.put.id}` : c.remove !== undefined ? `comment ${c.remove}` : c.reply ? `reply ${c.reply.discussion}` : "summary";

function applied(draft: PullRequestDraft, change: DraftChange): PullRequestDraft {
  const { put, remove, summary, reply } = change;
  let { comments, replies } = draft;
  if (put) comments = comments.some((c) => c.id === put.id) ? comments.map((c) => (c.id === put.id ? put : c)) : [...comments, put];
  if (remove !== undefined) comments = comments.filter((c) => c.id !== remove);
  if (reply) {
    const others = replies.filter((r) => r.discussion !== reply.discussion);
    replies = reply.body.trim() ? [...others, reply] : others;
  }
  return { ...draft, comments, replies, summary: summary ?? draft.summary };
}

export function useReview(scopeKey: string, scope: PullRequestScope, repo: string, number: number) {
  // The scope is made anew on every draw; its key says when it is another.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const host = useMemo(() => requestReviewer(scope, repo, number), [scopeKey, repo, number]);
  const [review, setReview] = useState<Omit<PullRequestReview, "draft"> | null>(null);
  const [draft, setDraft] = useState<PullRequestDraft | null>(null);
  const [patches, setPatches] = useState<ReadonlyMap<string, Patch>>(new Map());
  const [reading, setReading] = useState(true);
  const [failed, setFailed] = useState<string | null>(null);
  const [unsaved, setUnsaved] = useState<string | null>(null);
  const [posting, setPosting] = useState<string | null>(null);
  const [said, setSaid] = useState<Said | null>(null);

  const waiting = useRef(new Map<string, DraftChange>());
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const saving = useRef<Promise<void>>(Promise.resolve());
  const rev = useRef(0);
  /** Set the moment a post is pressed: a second click in the same frame finds it. */
  const busy = useRef(false);
  const reads = useRef(0);
  /** A save found changes made in another window, not yet looked at here. */
  const changedElsewhere = useRef(false);

  /** Saves what waits, after what is being saved. What could not be saved waits on. */
  const flush = useCallback((): Promise<void> => {
    clearTimeout(timer.current);
    saving.current = saving.current.then(async () => {
      while (waiting.current.size > 0) {
        const [[about, change]] = waiting.current;
        waiting.current.delete(about);
        try {
          const { draft: kept, error } = await host.draft(change);
          if (!kept) throw new Error(error);
          if (kept.rev > rev.current + 1) changedElsewhere.current = true;
          rev.current = kept.rev;
          setUnsaved(null);
          // Over what was typed since, the answer would undo it.
          if (waiting.current.size === 0) setDraft(kept);
        } catch (e) {
          if (!waiting.current.has(about)) waiting.current.set(about, change);
          setUnsaved(messageOf(e));
          return;
        }
      }
    });
    return saving.current;
  }, [host]);

  const change = useCallback(
    (next: DraftChange, now = false) => {
      setDraft((d) => d && applied(d, next));
      waiting.current.set(aboutOf(next), next);
      clearTimeout(timer.current);
      if (now) void flush();
      else timer.current = setTimeout(() => void flush(), SAVE_AFTER_MS);
    },
    [flush],
  );

  const read = useCallback(async () => {
    const mine = ++reads.current;
    setReading(true);
    await flush();
    try {
      const { review: got, error } = await host.read();
      if (mine !== reads.current) return;
      if (!got) throw new Error(error);
      const { draft: kept, ...rest } = got;
      rev.current = kept.rev;
      setReview(rest);
      setPatches(new Map());
      setDraft([...waiting.current.values()].reduce(applied, kept));
      setFailed(null);
    } catch (e) {
      if (mine === reads.current) setFailed(messageOf(e));
    } finally {
      if (mine === reads.current) setReading(false);
    }
  }, [host, flush]);

  useEffect(() => {
    void read();
    const leave = () => void flush();
    window.addEventListener("pagehide", leave);
    return () => {
      window.removeEventListener("pagehide", leave);
      leave();
    };
  }, [read, flush]);

  const setViewed = useCallback(
    async (path: string, sign: string, viewed: boolean) => {
      const mark = (as: "viewed" | "unviewed") => setReview((r) => r && { ...r, files: r.files.map((f) => (f.path === path ? { ...f, viewed: as } : f)) });
      mark(viewed ? "viewed" : "unviewed");
      // In step with the draft's changes, since on GitLab the mark is kept beside them.
      const work = saving.current.then(async () => {
        try {
          const { draft: kept, error } = await host.viewed(path, sign, viewed);
          if (!kept) throw new Error(error);
          rev.current = kept.rev;
        } catch (e) {
          mark(viewed ? "unviewed" : "viewed");
          setSaid({ kind: "viewed", why: messageOf(e) });
        }
      });
      saving.current = work;
      await work;
    },
    [host],
  );

  const loadFile = useCallback(
    async (path: string) => {
      const mine = reads.current;
      const put = (patch: Patch) => mine === reads.current && setPatches((all) => new Map(all).set(path, patch));
      put({ loading: true });
      try {
        put(await host.file(path));
      } catch (e) {
        put({ error: messageOf(e) });
      }
    },
    [host],
  );

  /** Posts once: nothing else is posted until it is answered, and it is never repeated on its own. */
  const post = async (what: string, sent: Said["kind"], ask: () => ReturnType<typeof host.submit>) => {
    if (busy.current) return;
    busy.current = true;
    setPosting(what);
    setSaid(null);
    changedElsewhere.current = false;
    try {
      await flush();
      if (waiting.current.size > 0) return;
      if (changedElsewhere.current) return setSaid({ kind: "draftMoved" });
      const { outcome, error, draft: kept } = await ask();
      if (kept) {
        rev.current = kept.rev;
        setDraft([...waiting.current.values()].reduce(applied, kept));
      }
      setSaid({ kind: outcome === "sent" ? sent : outcome, why: error });
      // What was sent shows as the host has it, and one approved is not offered again.
      if (outcome === "sent" || outcome === "sentNotApproved") await read();
    } catch (e) {
      setSaid({ kind: "unknown", why: messageOf(e) });
    } finally {
      busy.current = false;
      setPosting(null);
    }
  };
  const submit = (verdict: PullRequestVerdict["verdict"]) => {
    const head = review?.head ?? "";
    return post("review", "sent", () => host.submit(verdict, rev.current, head));
  };
  const reply = (discussion: string) => post(discussion, "replySent", () => host.reply(discussion, rev.current));

  return {
    review, draft, patches, reading, failed, unsaved, posting, said, change, setViewed, loadFile, submit, reply,
    read: () => (setSaid(null), read()),
    saveAgain: flush,
  };
}

export type ReviewState = ReturnType<typeof useReview>;
export type DraftComment = PullRequestDraftComment;
