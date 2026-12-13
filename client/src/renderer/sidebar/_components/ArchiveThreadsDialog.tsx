// The question before a thread group's threads go to the Archive at once
// (its menu's Archive all threads), worded and laid out as the close-threads
// question: what goes, by title. Nothing is deleted, so there is no history
// to choose about; each thread leaves its group as it is archived.
import type { ThreadRecord } from "../../../engine/wire.ts";
import { l10n } from "../../l10n.ts";
import { archiveThread } from "../../store.ts";
import { Button } from "../../ui/Button.tsx";
import { Dialog, DialogActions, DialogBody } from "../../ui/Dialog.tsx";
import { Refusal } from "../../ui/Text.tsx";
import { useAttempt } from "../../ui/useAttempt.ts";
import styles from "./CloseThreadDialog.module.scss";

/** Titles listed before the rest are counted. */
const SHOWN = 8;

export function ArchiveThreadsDialog(props: { threads: ThreadRecord[]; groupName: string; workspaceDir: string; onClose: () => void }) {
  const { threads } = props;
  const { refused, busy, attempt } = useAttempt(props.onClose);
  const n = threads.length;
  const words = l10n.threadGroup;
  return (
    <Dialog title={words.archiveTitle(n, props.groupName)} onClose={props.onClose}>
      <DialogBody>{words.archiveLead}</DialogBody>
      <ul className={styles.titles} data-archiving>
        {threads.slice(0, SHOWN).map((t) => (
          <li key={t.id}>{t.title || l10n.untitled}</li>
        ))}
        {n > SHOWN && <li className={styles.more}>{l10n.closeThreadsMore(n - SHOWN)}</li>}
      </ul>
      {refused && <Refusal>{refused}</Refusal>}
      <DialogActions>
        <Button onClick={props.onClose}>{l10n.cancel}</Button>
        <Button
          variant="primary"
          disabled={busy}
          data-action="confirm"
          onClick={() => attempt(async () => void (await Promise.all(threads.map((t) => archiveThread(t.id, true, props.workspaceDir)))))}
        >
          {words.archiveConfirm(n)}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
