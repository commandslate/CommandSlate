// The composer's Talk button, which starts a voice call on the chat's thread,
// and its End call button. Talk stands where Send does while the box is empty, so the composer
// shows `fallback` (its Send) wherever a call cannot start here: until the
// call is turned on in Settings > Voice, while a call is up, and outside the workspace window, where a second window would be a
// second voice in the room and a tab has no microphone.
import { type ReactNode, useEffect, useState } from "react";


import { l10n } from "../l10n.ts";
import { CAPABILITIES, HOST_WINDOW } from "../store.ts";
import { callLevels, endCall, startCall, useCall } from "./call.ts";
import { useVoiceCallSetup } from "./callSetup.ts";
import styles from "./DictationButton.module.scss";

export function CallButton(props: { threadId: string; fallback: ReactNode }) {
  const call = useCall();
  const setup = useVoiceCallSetup();
  const t = l10n.voice.call;
  // While a call is up, here or elsewhere, the slot is Send: `EndCallButton` ends the one here.
  if (!HOST_WINDOW || !CAPABILITIES.voice || !setup?.settings.enabled || call.phase !== "idle") return props.fallback;
  // What went wrong is said where the call was asked for.
  const problem = call.threadId === props.threadId ? call.problem : null;
  const tip = problem ? (call.detail ?? t.problems[problem]) : t.startTip;
  return (
    <button className={`${styles.mic} ${styles.talk}`} title={tip} aria-label={tip} data-action="voice-call" data-problem={problem ?? undefined} onClick={() => void startCall(props.threadId)}>
      <span className={styles.talkWave} aria-hidden>
        <i />
        <i />
        <i />
        <i />
        <i />
      </span>
    </button>
  );
}

/** The three dots' share of the level, so they never move as one. */
const DOT_WEIGHTS = [0.7, 1, 0.8];

/**
 * Ends the call on this thread, and shows it is live: three dots that rise
 * with the operator's voice and the assistant's. It stays in the composer
 * for the whole call, whatever Send's slot holds.
 */
export function EndCallButton(props: { threadId: string }) {
  const call = useCall();
  const [level, setLevel] = useState(0);
  const here = call.phase !== "idle" && call.threadId === props.threadId;
  useEffect(() => {
    if (!here) return;
    let shown = 0;
    const heard = (next: number) => {
      // Fast attack, slow release, so speech reads as movement, not flicker.
      const eased = next > shown ? next : shown * 0.7 + next * 0.3;
      if (Math.abs(eased - shown) > 0.01) setLevel((shown = eased));
    };
    callLevels.add(heard);
    return () => void callLevels.delete(heard);
  }, [here]);
  if (!here) return null;
  const t = l10n.voice.call;
  return (
    <button className={styles.endCall} title={t.endTip} data-action="voice-call-end" data-state={call.phase} onClick={endCall}>
      <span className={styles.dots} aria-hidden>
        {DOT_WEIGHTS.map((w, i) => (
          <i key={i} style={{ height: 4 + 12 * Math.min(1, level * w) }} />
        ))}
      </span>
      {t.endCall}
    </button>
  );
}
