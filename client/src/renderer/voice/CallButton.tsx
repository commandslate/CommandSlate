// The composer's Talk button: starts a voice call on the chat's thread, and
// ends it. It stands where Send does while the box is empty, so the composer
// shows `fallback` (its Send) wherever a call cannot start here: until the
// call is turned on in Settings > Voice, while a call is up on another
// thread, and outside the workspace window, where a second window would be a
// second voice in the room and a tab has no microphone.
import type { ReactNode } from "react";

import { AudioLines } from "lucide-react";

import { l10n } from "../l10n.ts";
import { CAPABILITIES, HOST_WINDOW } from "../store.ts";
import { endCall, startCall, useCall } from "./call.ts";
import { useVoiceCallSetup } from "./callSetup.ts";
import styles from "./DictationButton.module.scss";

export function CallButton(props: { threadId: string; fallback: ReactNode }) {
  const call = useCall();
  const setup = useVoiceCallSetup();
  const t = l10n.voice.call;
  if (!HOST_WINDOW || !CAPABILITIES.voice || !setup?.settings.enabled) return props.fallback;
  if (call.phase !== "idle") {
    if (call.threadId !== props.threadId) return props.fallback;
    const tip = t.endTip;
    return (
      <button className={styles.endCall} title={tip} data-action="voice-call-end" data-state={call.phase} onClick={endCall}>
        <span className={styles.dots} aria-hidden>
          <i />
          <i />
          <i />
        </span>
        {t.endCall}
      </button>
    );
  }
  // What went wrong is said where the call was asked for.
  const problem = call.threadId === props.threadId ? call.problem : null;
  const tip = problem ? (call.detail ?? t.problems[problem]) : t.startTip;
  return (
    <button className={`${styles.mic} ${styles.talk}`} title={tip} aria-label={tip} data-action="voice-call" data-problem={problem ?? undefined} onClick={() => void startCall(props.threadId)}>
      <AudioLines size={18} />
    </button>
  );
}
