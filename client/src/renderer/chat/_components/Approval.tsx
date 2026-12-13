import { ShieldQuestion } from "lucide-react";
import { useState } from "react";

import type { ToolApproval } from "../../../engine/wire.ts";
import { l10n } from "../../l10n.ts";
import { Button } from "../../ui/Button.tsx";
import { Dialog, DialogActions } from "../../ui/Dialog.tsx";
import { commandOf, inputOf, purposeOf, toolName, type ApprovalAnswer } from "../_lib/approvals.ts";
import styles from "./Approval.module.scss";

/**
 * A tool use the agent waits on: what it would run, and the operator's
 * answer. The oldest shows; the rest are counted, and each takes its turn.
 */
export function Approval(props: {
  waiting: ToolApproval[];
  onAnswer: (requestId: string, answer: ApprovalAnswer) => Promise<void>;
  /** Asked as a Yes / No dialog over the window, naming who asks, instead of a card over the composer. */
  dialog?: { asker: string };
}) {
  const [answering, setAnswering] = useState<string | null>(null);
  const approval = props.waiting[0];
  if (!approval) return null;

  const command = commandOf(approval);
  const purpose = purposeOf(approval);
  const tool = toolName(approval.tool);
  const busy = answering === approval.requestId;
  const answer = (given: ApprovalAnswer) => {
    setAnswering(approval.requestId);
    void props.onAnswer(approval.requestId, given).finally(() => setAnswering(null));
  };

  if (props.dialog) {
    // Escape and the scrim are a no, as is the button the keyboard lands on.
    return (
      <Dialog title={command ? l10n.approvalCommand : l10n.approvalTool(tool)} onClose={() => !busy && answer({ allow: false })}>
        <div className={styles.dialogBody} data-approval={approval.requestId}>
          <p className={styles.asker}>
            {l10n.approvalAsker(props.dialog.asker)}
            {props.waiting.length > 1 && <span className={styles.more}>{l10n.approvalMore(props.waiting.length - 1)}</span>}
          </p>
          {purpose && <p className={styles.purpose}>{purpose}</p>}
          <pre className={styles.input}>{command || inputOf(approval)}</pre>
          {approval.reason && <span className={styles.reason}>{approval.reason}</span>}
        </div>
        <DialogActions>
          <Button variant="quiet" autoFocus disabled={busy} data-action="deny" onClick={() => answer({ allow: false })}>
            {l10n.approvalNo}
          </Button>
          {approval.canRemember && (
            <Button disabled={busy} data-action="allow-always" onClick={() => answer({ allow: true, remember: true })}>
              {l10n.approvalAlways(tool)}
            </Button>
          )}
          <Button variant="primary" disabled={busy} data-action="allow" onClick={() => answer({ allow: true })}>
            {l10n.approvalYes}
          </Button>
        </DialogActions>
      </Dialog>
    );
  }

  return (
    <div className={styles.band}>
      <section className={styles.card} data-approval={approval.requestId} aria-label={l10n.approvalLabel}>
        <header className={styles.head}>
          <ShieldQuestion size={15} className={styles.icon} />
          <span className={styles.title}>{command ? l10n.approvalCommand : l10n.approvalTool(tool)}</span>
          {props.waiting.length > 1 && <span className={styles.more}>{l10n.approvalMore(props.waiting.length - 1)}</span>}
        </header>
        {purpose && <p className={styles.purpose}>{purpose}</p>}
        <pre className={styles.input}>{command || inputOf(approval)}</pre>
        <footer className={styles.answers}>
          {approval.reason && <span className={styles.reason}>{approval.reason}</span>}
          <Button variant="quiet" disabled={busy} data-action="deny" onClick={() => answer({ allow: false })}>
            {l10n.approvalDeny}
          </Button>
          {approval.canRemember && (
            <Button disabled={busy} data-action="allow-always" onClick={() => answer({ allow: true, remember: true })}>
              {l10n.approvalAlways(tool)}
            </Button>
          )}
          <Button variant="primary" disabled={busy} data-action="allow" onClick={() => answer({ allow: true })}>
            {l10n.approvalAllow}
          </Button>
        </footer>
      </section>
    </div>
  );
}
