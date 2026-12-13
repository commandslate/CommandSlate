import { useState } from "react";
import { l10n } from "../../l10n.ts";
import { OutsideLevelPicker } from "../../settings/_components/OutsideLevelPicker.tsx";
import { answerOutsideApproval, type OutsideApproval, type OutsideLevel, useStore } from "../../store.ts";
import { Button } from "../../ui/Button.tsx";
import { Dialog, DialogActions } from "../../ui/Dialog.tsx";
import styles from "./OutsideApprovalDialog.module.scss";

const t = l10n.outside;

/**
 * "Allow {name} to use your threads?", with Read only first and chosen. A null answer is a refusal: Escape,
 * the scrim and Don't allow all give null; only Allow gives a level.
 */
export function OutsideApprovalDialog(props: { ask: OutsideApproval; onAnswer: (level: OutsideLevel | null) => void }) {
  const { ask, onAnswer } = props;
  const [level, setLevel] = useState<OutsideLevel>("read");
  return (
    <Dialog title={t.approvalTitle(ask.clientName)} onClose={() => onAnswer(null)}>
      <div className={styles.body} data-outside-approval={ask.requestId}>
        {ask.environmentId && <p data-prompt-from={ask.environmentId}>{t.promptOn(ask.hostName ?? ask.environmentId)}</p>}
        <p>{t.approvalMessage(ask.clientName, ask.callback)}</p>
        <OutsideLevelPicker name={`outside-approval-${ask.requestId}`} label={t.approvalLevels} level={level} onChange={setLevel} />
      </div>
      <DialogActions>
        {/* The safe landing spot for the keyboard on open: Escape and Enter refuse. */}
        <Button variant="quiet" data-action="outside-deny" autoFocus onClick={() => onAnswer(null)}>
          {t.approvalDeny}
        </Button>
        <Button variant="primary" data-action="outside-allow" onClick={() => onAnswer(level)}>
          {t.approvalAllow}
        </Button>
      </DialogActions>
    </Dialog>
  );
}

/** The engine's waiting sign-in, if any; keyed so each ask starts on Read only. */
export function OutsideApprovalQuestion() {
  const ask = useStore((s) => s.outsideApproval);
  if (!ask) return null;
  return <OutsideApprovalDialog key={ask.requestId} ask={ask} onAnswer={(level) => void answerOutsideApproval(ask.requestId, level, ask.environmentId).catch(() => undefined)} />;
}
