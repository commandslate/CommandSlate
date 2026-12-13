import { l10n } from "../../l10n.ts";
import { answerOperatorConfirm, type OperatorConfirm, useStore } from "../../store.ts";
import { Button } from "../../ui/Button.tsx";
import { Dialog, DialogActions } from "../../ui/Dialog.tsx";
import styles from "./OutsideApprovalDialog.module.scss";

const t = l10n.outside;

/**
 * An agent's land, pull request or release, waiting on the operator's yes
 * (confirm1). Who asks is shown as the agent named itself, never trusted.
 * Escape, the scrim and Not now are all a no; only the named action is a yes.
 */
export function OperatorConfirmDialog(props: { ask: OperatorConfirm; onAnswer: (approve: boolean) => void }) {
  const { ask, onAnswer } = props;
  return (
    <Dialog title={ask.title} onClose={() => onAnswer(false)}>
      <div className={styles.body} data-operator-confirm={ask.requestId}>
        <p data-prompt-from={ask.environmentId}>{ask.hostName ? t.confirmAskerOn(ask.by, ask.hostName) : t.confirmAsker(ask.by)}</p>
        {ask.detail.length > 0 && (
          <ul>
            {ask.detail.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        )}
        <p>{t.confirmHint[ask.kind] ?? ""}</p>
      </div>
      <DialogActions>
        {/* The safe landing spot for the keyboard on open: Escape and Enter say no. */}
        <Button variant="quiet" data-action="confirm-no" autoFocus onClick={() => onAnswer(false)}>
          {t.confirmNo}
        </Button>
        <Button variant="primary" data-action="confirm-yes" onClick={() => onAnswer(true)}>
          {t.confirmYes[ask.kind] ?? t.confirmYes.land}
        </Button>
      </DialogActions>
    </Dialog>
  );
}

/** The engine's waiting confirm, if any. */
export function OperatorConfirmQuestion() {
  const ask = useStore((s) => s.operatorConfirm);
  if (!ask) return null;
  return <OperatorConfirmDialog key={ask.requestId} ask={ask} onAnswer={(approve) => void answerOperatorConfirm(ask.requestId, approve, ask.environmentId)} />;
}
