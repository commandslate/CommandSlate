// Something the voice call's assistant said aloud, in the thread's timeline
// where it was said. It is the call's own talk, not the thread agent's
// message: quieter, and marked with the call's waveform.
import { AudioLines } from "lucide-react";

import { l10n } from "../../l10n.ts";
import styles from "./VoiceLine.module.scss";

export function VoiceLine(props: { text: string }) {
  return (
    <div className={styles.line} data-part="voice-line">
      <span className={styles.mark} title={l10n.voice.call.saidTip} aria-label={l10n.voice.call.saidTip} role="img">
        <AudioLines size={14} />
      </span>
      <span className={styles.text}>{props.text}</span>
    </div>
  );
}
