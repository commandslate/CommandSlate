// "Loading whisper.cpp" in the bottom bar while a warm whisper server loads
// its model (at launch, or for a dictation). Hidden otherwise.
import { useEffect, useState } from "react";

import { l10n } from "../../l10n.ts";
import styles from "./WhisperLoadingIndicator.module.scss";

export function WhisperLoadingIndicator() {
  const [count, setCount] = useState(0);
  useEffect(
    () =>
      window.commandslate.onEvent((event) => {
        if (event.type === "whisperLoading") setCount(event.count);
      }),
    [],
  );
  if (count <= 0) return null;
  return (
    <span className={styles.segment} title={l10n.voice.loadingWhisperTooltip} data-part="whisper-loading">
      <span className={styles.spinner} />
      {l10n.voice.loadingWhisper}
    </span>
  );
}
