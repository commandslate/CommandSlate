// The question before a thread is closed for good: what stops, what stays
// on disk, and whether its history goes too.
import { useMemo, useState } from "react";

import type { ThreadRecord } from "../../../engine/wire.ts";
import { l10n } from "../../l10n.ts";
import { deleteThread } from "../../store.ts";
import { Button } from "../../ui/Button.tsx";
import { Checkbox } from "../../ui/Checkbox.tsx";
import { Dialog, DialogActions, DialogBody } from "../../ui/Dialog.tsx";
import { Refusal } from "../../ui/Text.tsx";
import { useAttempt } from "../../ui/useAttempt.ts";
import styles from "./CloseThreadDialog.module.scss";
import { RemovalNotice, useRemoval } from "./RemovalNotice.tsx";

export function CloseThreadDialog(props: { thread: ThreadRecord; workspaceDir?: string; onClose: () => void }) {
  const { thread } = props;
  const { refused, busy, attempt } = useAttempt(props.onClose);
  const [destroy, setDestroy] = useState(false);
  const { removal, loading } = useRemoval(useMemo(() => [thread], [thread]), props.workspaceDir);
  // An adopted workspace's thread has no directory of its own to delete.
  const ownsHistory = thread.dir !== ".";
  const worktrees = thread.worktrees?.length ?? 0;
  return (
    <Dialog title={l10n.closeThreadTitle(thread.title || l10n.untitled)} onClose={props.onClose}>
      <DialogBody>{l10n.closeThreadLead}</DialogBody>
      <ul className={styles.risks}>
        <li data-risk="history">{!ownsHistory ? l10n.closeThreadNothingDeleted : destroy ? l10n.closeThreadDeleted : l10n.closeThreadKept}</li>
        {worktrees > 0 && <li>{l10n.closeThreadWorktrees(worktrees)}</li>}
      </ul>
      <RemovalNotice removal={removal} loading={loading} />
      {ownsHistory && (
        <Checkbox checked={destroy} onChange={setDestroy} data-action="destroy-history">
          {l10n.closeThreadDestroyHistory}
        </Checkbox>
      )}
      {refused && <Refusal>{refused}</Refusal>}
      <DialogActions>
        <Button onClick={props.onClose}>{l10n.cancel}</Button>
        <Button variant="danger" disabled={busy} data-action="confirm" onClick={() => attempt(() => deleteThread(thread.id, destroy && ownsHistory, props.workspaceDir))}>
          {destroy && ownsHistory ? l10n.closeThreadAndDelete : l10n.closeThreadConfirm}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
