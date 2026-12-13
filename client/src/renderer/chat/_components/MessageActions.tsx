import { Square, Volume2 } from "lucide-react";
import type { ReactNode } from "react";

import { l10n } from "../../l10n.ts";
import { clockTime } from "../../lib/time.ts";
import { CAPABILITIES } from "../../store.ts";
import { CopyButton } from "../../ui/CopyButton.tsx";
import { readOutReply, stopReadOut, useReadingOut } from "../../voice/tts.ts";
import styles from "./MessageActions.module.scss";

/** Reads a message aloud, or stops it. */
function Listen(props: { id: string; text: string }) {
  const speaking = useReadingOut(props.id);
  return (
    <button
      className={styles.action}
      title={speaking ? l10n.stopListening : l10n.listen}
      data-action="listen"
      data-on={speaking || undefined}
      onClick={() => (speaking ? stopReadOut() : void readOutReply(props.id, props.text))}
    >
      {speaking ? <Square size={12} /> : <Volume2 size={13} />}
    </button>
  );
}

/**
 * The quiet line under a message: copy, read aloud where it is the agent's,
 * and when it was said. Faint until the message is hovered, and fully there
 * while it is being read.
 */
export function MessageActions(props: { id: string; text: string; at: number; align: "left" | "right"; listen?: boolean; children?: ReactNode }) {
  return (
    <div className={styles.actions} data-align={props.align}>
      <CopyButton text={props.text} />
      {props.children}
      {/* Voice runs in the app's main process, so a browser tab has none. */}
      {props.listen && CAPABILITIES.voice && <Listen id={props.id} text={props.text} />}
      <time className={styles.time}>{clockTime(props.at)}</time>
    </div>
  );
}
