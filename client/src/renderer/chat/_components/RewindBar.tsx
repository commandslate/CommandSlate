import { History, Undo2, X } from "lucide-react";
import { useState } from "react";

import type { RewindNotice } from "../../../engine/wire.ts";
import { l10n } from "../../l10n.ts";
import { Button } from "../../ui/Button.tsx";
import { IconButton } from "../../ui/IconButton.tsx";
import styles from "./RewindBar.module.scss";

/** What the bar says a rewind did (`RewindBar`). */
function rewindLines(notice: RewindNotice): string {
  const lines = [
    notice.mode === "both" ? l10n.rewind.barBoth(notice.files) : notice.mode === "conversation" ? l10n.rewind.barConversation : l10n.rewind.barCode(notice.files),
  ];
  if (notice.commitsKept) lines.push(l10n.rewind.barCommitsKept(notice.commitCount));
  if (notice.failedRepos.length > 0) lines.push(l10n.rewind.barFailed(notice.failedRepos.join(", ")));
  return lines.join(" ");
}

/** The quiet bar a rewind leaves under the conversation: what it did, and Undo, until the next message goes out. */
export function RewindBar(props: { notice?: RewindNotice; onUndo: () => Promise<void>; onDismiss: () => void }) {
  const [undoing, setUndoing] = useState(false);
  if (!props.notice) return null;
  const undo = () => {
    setUndoing(true);
    props.onUndo().finally(() => setUndoing(false));
  };
  return (
    <div className={styles.bar} role="status" aria-live="polite" data-part="rewind-bar">
      <History size={13} className={styles.mark} />
      <span className={styles.text}>{rewindLines(props.notice)}</span>
      {props.notice.canUndo && (
        <Button variant="quiet" data-action="rewind-undo" disabled={undoing} onClick={undo}>
          <Undo2 size={13} /> {l10n.rewind.undo}
        </Button>
      )}
      <IconButton title={l10n.rewind.dismiss} aria-label={l10n.rewind.dismiss} data-action="rewind-dismiss" onClick={props.onDismiss}>
        <X size={14} />
      </IconButton>
    </div>
  );
}
