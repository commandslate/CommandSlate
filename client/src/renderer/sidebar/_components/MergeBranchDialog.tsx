// Picks the threads to merge into a thread: the other open threads, by title.
// The engine's mergeCandidates lists every local branch; only those an open
// thread works on are offered, so long-merged branches left on disk stay out.
// Several can be ticked, as an integration thread takes the threads it brings
// together; Merge hands them all to the thread's agent in one message, which
// merges them in one go. Arrows move, Space ticks, Enter merges.
import { Check } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import type { ThreadRecord } from "../../../engine/wire.ts";
import { ago } from "../../lib/ago.ts";
import { l10n } from "../../l10n.ts";
import { askToMergeThreads, mergeCandidates, MERGE_THREADS_MAX, useStore, type MergeCandidate } from "../../store.ts";
import { Button } from "../../ui/Button.tsx";
import { Dialog, DialogActions, DialogBody } from "../../ui/Dialog.tsx";
import { Field } from "../../ui/Field.tsx";
import { Refusal } from "../../ui/Text.tsx";
import styles from "./MergeBranchDialog.module.scss";

/** A thread on offer: its branch, as the engine read it, and the thread that works on it. */
type Row = MergeCandidate & { thread: ThreadRecord };

/** A thread still on the board: not archived, merged, abandoned or moved to another computer. */
const open = (thread: ThreadRecord) => !thread.archivedAt && !thread.outcome && !thread.movedTo;

/**
 * One row per other open thread with a branch among the candidates, at its
 * newest branch, in the engine's order. [wanted] is the branch the dialog was
 * opened for, offered even when its thread has since closed (a fork's card
 * asks for it by name).
 */
export function rows(branches: MergeCandidate[], threads: ThreadRecord[], self: string, wanted?: string): Row[] {
  const owner = new Map<string, ThreadRecord>();
  for (const thread of threads) {
    if (thread.id === self) continue;
    for (const worktree of thread.worktrees ?? []) {
      if (owner.has(worktree.branch)) continue;
      if (open(thread) || worktree.branch === wanted) owner.set(worktree.branch, thread);
    }
  }
  const seen = new Set<string>();
  return branches.flatMap((b) => {
    const thread = owner.get(b.name);
    if (!thread || seen.has(thread.id)) return [];
    seen.add(thread.id);
    return [{ ...b, thread }];
  });
}

/** A match in the thread title or branch name ranks ahead of a match in the last commit's subject. */
function matching(all: Row[], query: string): Row[] {
  const q = query.trim().toLowerCase();
  if (q === "") return all;
  const named = (r: Row) => r.name.toLowerCase().includes(q) || (r.thread.title ?? "").toLowerCase().includes(q);
  return [...all.filter(named), ...all.filter((r) => !named(r) && r.subject.toLowerCase().includes(q))];
}

export function MergeBranchDialog(props: {
  thread: ThreadRecord;
  /** A branch to start the search on, when what opened the dialog has one in mind. */
  search?: string;
  onClose: () => void;
}) {
  const { thread } = props;
  const threads = useStore((s) => s.threads);
  const [read, setRead] = useState<{ branch: string; branches: MergeCandidate[] } | null>(null);
  const [refused, setRefused] = useState<string | null>(null);
  const [query, setQuery] = useState(props.search ?? "");
  const [at, setAt] = useState(0);
  // Thread ids, in the order they were ticked: the order they merge in.
  const [ticked, setTicked] = useState<string[]>([]);
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    mergeCandidates(thread.id).then(setRead, (e: Error) => setRefused(e.message));
  }, [thread.id]);
  const offered = rows(read?.branches ?? [], threads, thread.id, props.search);
  const matches = matching(offered, query);
  const highlight = Math.min(at, Math.max(matches.length - 1, 0));
  const toggle = (row: Row | undefined) => {
    if (!row) return;
    const id = row.thread.id;
    setTicked((was) => (was.includes(id) ? was.filter((n) => n !== id) : was.length < MERGE_THREADS_MAX ? [...was, id] : was));
  };
  const full = ticked.length >= MERGE_THREADS_MAX;
  // The ticked ones, or with none the highlighted one.
  const chosen = ticked.length > 0 ? ticked : matches[highlight] ? [matches[highlight].thread.id] : [];
  const merge = () => {
    if (chosen.length === 0) return;
    const picked = chosen.flatMap((id) => offered.find((r) => r.thread.id === id)?.thread ?? []);
    props.onClose();
    void askToMergeThreads(thread.id, picked);
  };
  const move = (by: number) => {
    const next = Math.max(0, Math.min(matches.length - 1, highlight + by));
    setAt(next);
    list.current?.querySelector(`[data-index="${next}"]`)?.scrollIntoView({ block: "nearest" });
  };
  const now = Date.now();
  return (
    <Dialog title={l10n.threadMergePickTitle(thread.title || read?.branch || thread.worktrees?.[0]?.branch || l10n.untitled)} onClose={props.onClose}>
      <DialogBody>{l10n.threadMergePickHint}</DialogBody>
      {offered.length > 0 && (
        <Field
          autoFocus
          value={query}
          placeholder={l10n.threadMergePickSearch}
          data-action="merge-branch-search"
          onChange={(e) => (setQuery(e.target.value), setAt(0))}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown") (e.preventDefault(), move(1));
            if (e.key === "ArrowUp") (e.preventDefault(), move(-1));
            if (e.key === " " && query.trim() === "") (e.preventDefault(), toggle(matches[highlight]));
            if (e.key === "Enter") (e.preventDefault(), merge());
          }}
        />
      )}
      {refused && <Refusal>{refused}</Refusal>}
      {read && matches.length === 0 && <p className={styles.empty}>{offered.length === 0 ? l10n.threadMergePickNone : l10n.threadMergePickNoMatch(query.trim())}</p>}
      {matches.length > 0 && (
        <div className={styles.list} ref={list} role="listbox" aria-multiselectable="true">
          {matches.map((row, index) => {
            const order = ticked.indexOf(row.thread.id);
            return (
              <div
                key={row.thread.id}
                className={styles.row}
                role="option"
                aria-selected={order >= 0}
                data-highlight={index === highlight || undefined}
                data-index={index}
                data-merge-branch={row.name}
                onMouseEnter={() => setAt(index)}
                onClick={() => toggle(row)}
              >
                <span className={styles.tick} aria-hidden>
                  {order >= 0 && (ticked.length > 1 ? <span className={styles.order}>{order + 1}</span> : <Check size={12} />)}
                </span>
                <div className={styles.text}>
                  <div className={styles.line}>
                    <span className={styles.title}>{row.thread.title || l10n.untitled}</span>
                    {row.lastCommitAt !== undefined && <span className={styles.ago}>{ago(new Date(row.lastCommitAt * 1000).toISOString(), now)}</span>}
                  </div>
                  <div className={styles.branch}>{row.name}</div>
                  {row.subject && <div className={styles.subject}>{row.subject}</div>}
                </div>
              </div>
            );
          })}
        </div>
      )}
      {full && <p className={styles.empty}>{l10n.threadMergePickFull(MERGE_THREADS_MAX)}</p>}
      <DialogActions>
        <Button onClick={props.onClose}>{l10n.cancel}</Button>
        <Button variant="primary" disabled={chosen.length === 0} data-action="confirm" onClick={merge}>
          {l10n.threadMergePickMerge(chosen.length)}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
