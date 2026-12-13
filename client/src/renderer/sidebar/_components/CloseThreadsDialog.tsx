// The question before several threads close at once: the marked rows on
// Delete, or a whole group from its head's trash. Names what goes, and
// whether their history goes too.
import { useState } from "react";

import type { ThreadRecord } from "../../../engine/wire.ts";
import { l10n } from "../../l10n.ts";
import { deleteThreads } from "../../store.ts";
import { Button } from "../../ui/Button.tsx";
import { Checkbox } from "../../ui/Checkbox.tsx";
import { Dialog, DialogActions, DialogBody } from "../../ui/Dialog.tsx";
import { Refusal } from "../../ui/Text.tsx";
import { useAttempt } from "../../ui/useAttempt.ts";
import styles from "./CloseThreadDialog.module.scss";
import { RemovalNotice, useRemoval } from "./RemovalNotice.tsx";

/** Titles listed before the rest are counted. */
const SHOWN = 8;

export function CloseThreadsDialog(props: { threads: ThreadRecord[]; onClose: () => void }) {
  const { threads } = props;
  const { refused, busy, attempt } = useAttempt(props.onClose);
  const [destroy, setDestroy] = useState(false);
  const { removal, loading } = useRemoval(threads);
  const n = threads.length;
  // An adopted workspace's thread has no directory of its own to delete.
  const ownsHistory = threads.some((t) => t.dir !== ".");
  const destroying = destroy && ownsHistory;
  return (
    <Dialog title={l10n.closeThreadsTitle(n)} onClose={props.onClose}>
      <DialogBody>{l10n.closeThreadsLead}</DialogBody>
      <ul className={styles.risks}>
        <li data-risk="history">{!ownsHistory ? l10n.closeThreadNothingDeleted : destroying ? l10n.closeThreadsDeleted : l10n.closeThreadsKept}</li>
      </ul>
      <ul className={styles.titles} data-closing>
        {threads.slice(0, SHOWN).map((t) => (
          <li key={t.id}>{t.title || l10n.untitled}</li>
        ))}
        {n > SHOWN && <li className={styles.more}>{l10n.closeThreadsMore(n - SHOWN)}</li>}
      </ul>
      <RemovalNotice removal={removal} loading={loading} many />
      {ownsHistory && (
        <Checkbox checked={destroy} onChange={setDestroy} data-action="destroy-history">
          {l10n.closeThreadDestroyHistory}
        </Checkbox>
      )}
      {refused && <Refusal>{refused}</Refusal>}
      <DialogActions>
        <Button onClick={props.onClose}>{l10n.cancel}</Button>
        <Button
          variant="danger"
          disabled={busy}
          data-action="confirm"
          onClick={() =>
            attempt(() =>
              deleteThreads(
                threads.map((t) => t.id),
                destroying,
              ),
            )
          }
        >
          {destroying ? l10n.closeThreadsAndDelete(n) : l10n.closeThreadsConfirm(n)}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
