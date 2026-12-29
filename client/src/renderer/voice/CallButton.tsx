// The composer's call button: starts a voice call on the chat's thread, and
// ends it. Shown only once the call is turned on in Settings > Voice, and
// only in the workspace window: a second window would be a second voice in
// the room, and a tab has no microphone.
import { Phone, PhoneOff } from "lucide-react";

import { l10n } from "../l10n.ts";
import { CAPABILITIES, HOST_WINDOW } from "../store.ts";
import { endCall, startCall, useCall } from "./call.ts";
import { useVoiceCallSetup } from "./callSetup.ts";
import styles from "./DictationButton.module.scss";

export function CallButton(props: { threadId: string }) {
  const call = useCall();
  const setup = useVoiceCallSetup();
  const t = l10n.voice.call;
  if (!HOST_WINDOW || !CAPABILITIES.voice || !setup?.settings.enabled) return null;
  if (call.phase !== "idle") {
    const here = call.threadId === props.threadId;
    const tip = here ? t.endTip : t.elsewhere;
    return (
      <button className={styles.mic} title={tip} aria-label={tip} disabled={!here} data-action="voice-call-end" data-state={call.phase} onClick={endCall}>
        <PhoneOff size={18} />
      </button>
    );
  }
  // What went wrong is said where the call was asked for.
  const problem = call.threadId === props.threadId ? call.problem : null;
  const tip = problem ? (call.detail ?? t.problems[problem]) : t.startTip;
  return (
    <button className={styles.mic} title={tip} aria-label={tip} data-action="voice-call" data-problem={problem ?? undefined} onClick={() => void startCall(props.threadId)}>
      <Phone size={18} />
    </button>
  );
}
