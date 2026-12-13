import type { RewindPlanReply } from "../../../engine/wire.ts";
import { l10n } from "../../l10n.ts";
import { Button } from "../../ui/Button.tsx";
import { Dialog, DialogActions } from "../../ui/Dialog.tsx";
import { Refusal } from "../../ui/Text.tsx";
import { useAttempt } from "../../ui/useAttempt.ts";
import { WARNING_LIST_MAX } from "../_lib/rewind.ts";
import styles from "./RewindWarning.module.scss";

/**
 * Asks before a code rewind that would overwrite files changed outside the
 * chat, or that leaves commits made since in place.
 */
export function RewindWarning(props: { plan: RewindPlanReply; onConfirm: () => Promise<unknown>; onClose: () => void }) {
  const { refused, busy, attempt } = useAttempt(props.onClose);
  const { plan } = props;
  const shown = plan.handEdited.slice(0, WARNING_LIST_MAX);
  return (
    <Dialog title={l10n.rewind.warningTitle} onClose={props.onClose}>
      <div className={styles.body} data-part="rewind-warning">
        {plan.commitsMade && <p>{plan.commitsCounted ? l10n.rewind.warningCommits(plan.commitCount) : l10n.rewind.warningHeadMoved}</p>}
        {plan.handEdited.length > 0 && (
          <>
            <p>{l10n.rewind.warningHandEdits(plan.handEdited.length)}</p>
            <ul className={styles.files}>
              {shown.map((path) => (
                <li key={path} className={styles.file}>
                  {path}
                </li>
              ))}
              {plan.handEdited.length > shown.length && <li className={styles.more}>{l10n.rewind.warningMore(plan.handEdited.length - shown.length)}</li>}
            </ul>
          </>
        )}
      </div>
      {refused && <Refusal>{refused}</Refusal>}
      <DialogActions>
        <Button onClick={props.onClose}>{l10n.cancel}</Button>
        <Button variant="primary" autoFocus disabled={busy} data-action="confirm" onClick={() => attempt(props.onConfirm)}>
          {l10n.rewind.warningConfirm}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
