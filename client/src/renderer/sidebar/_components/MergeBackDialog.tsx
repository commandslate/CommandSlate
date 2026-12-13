// Merges a fork back into the thread it was forked from: the operator reads
// and edits a summary, started from the fork's last reply, and it is added
// to that thread as one message. Nothing is merged in git here.
import { useEffect, useState } from "react";

import type { ThreadRecord } from "../../../engine/wire.ts";
import { l10n } from "../../l10n.ts";
import { forkSummary, mergeBackFork, useStore } from "../../store.ts";
import { Button } from "../../ui/Button.tsx";
import { Dialog, DialogActions, DialogBody } from "../../ui/Dialog.tsx";
import { TextArea } from "../../ui/TextArea.tsx";
import { Refusal } from "../../ui/Text.tsx";
import { useAttempt } from "../../ui/useAttempt.ts";
import { forkState, mergeBackBlocked } from "../forks.ts";
import styles from "./MergeBackDialog.module.scss";

export function MergeBackDialog(props: { thread: ThreadRecord; onClose: () => void }) {
  const { thread } = props;
  const threads = useStore((s) => s.threads);
  const fork = forkState(thread, threads);
  /** Null until the fork's last reply is read; a read that fails leaves it to be written by hand. */
  const [summary, setSummary] = useState<string | null>(null);
  const [unread, setUnread] = useState<string | null>(null);
  useEffect(() => {
    let current = true;
    forkSummary(thread.id).then(
      (text) => current && setSummary(text),
      (e: Error) => current && (setSummary(""), setUnread(e.message)),
    );
    return () => {
      current = false;
    };
  }, [thread.id]);
  const { refused, busy, attempt } = useAttempt(props.onClose);
  if (!fork) return null;
  const blocked = mergeBackBlocked(fork, summary);
  return (
    <Dialog title={l10n.fork.mergeBackTitle(fork.parentTitle)} onClose={props.onClose}>
      <DialogBody>{l10n.fork.mergeBackBody}</DialogBody>
      {fork.parentGone ? (
        <Refusal>{l10n.fork.mergeBackParentGone}</Refusal>
      ) : (
        <>
          <TextArea
            autoFocus
            rows={8}
            className={styles.summary}
            value={summary ?? ""}
            disabled={summary === null}
            placeholder={summary === null ? l10n.fork.mergeBackReading : l10n.fork.mergeBackSummary}
            aria-label={l10n.fork.mergeBackSummary}
            data-action="merge-back-summary"
            onChange={(e) => setSummary(e.target.value)}
          />
          {blocked === "empty" && <p className={styles.quiet}>{unread ?? l10n.fork.mergeBackEmpty}</p>}
          {fork.mergedBack && <p className={styles.quiet}>{l10n.fork.mergeBackAgain}</p>}
        </>
      )}
      {refused && <Refusal>{refused}</Refusal>}
      <DialogActions>
        <Button onClick={props.onClose}>{l10n.cancel}</Button>
        <Button variant="primary" disabled={busy || blocked !== null} data-action="confirm" onClick={() => attempt(() => mergeBackFork(thread.id, (summary ?? "").trim()))}>
          {l10n.fork.mergeBackConfirm}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
