// The call, floating over the window while the operator is anywhere but its
// thread: what the voice is doing, which thread it is on and a way back to
// it, the microphone's mute and the hang-up. On the call's own thread the
// composer's button and the bottom bar already say all of it.
import { ArrowRight, Mic, MicOff, PhoneOff } from "lucide-react";

import { l10n } from "../l10n.ts";
import { selectThread, useStore } from "../store.ts";
import { IconButton } from "../ui/IconButton.tsx";
import { endCall, toggleMute, useCall, type CallState } from "./call.ts";
import styles from "./CallBar.module.scss";

export function CallBar() {
  const call = useCall();
  const elsewhere = useStore((s) => s.view !== "thread" || s.threadId !== call.threadId);
  const title = useStore((s) => s.threads.find((thread) => thread.id === call.threadId)?.title);
  if (call.phase === "idle" || !call.threadId || !elsewhere) return null;
  const threadId = call.threadId;
  return <CallBarView call={call} title={title ?? ""} onThread={() => selectThread(threadId)} onMute={() => void toggleMute()} onEnd={endCall} />;
}

/** The bar itself, for a call as it stands. */
export function CallBarView(props: { call: CallState; title: string; onThread: () => void; onMute: () => void; onEnd: () => void }) {
  const { call } = props;
  const t = l10n.voice.call;
  const name = props.title || t.untitled;
  const doing = call.phase === "connecting" ? t.connecting : call.muted ? t.muted : t.agent[call.agent];
  return (
    <div className={styles.bar} role="group" aria-label={t.barLabel} data-part="voice-call-bar" data-activity={call.phase === "connecting" ? "joining" : call.muted ? "muted" : call.agent}>
      {/* The bars move by what the voice is doing; the words beside them say it. */}
      <span className={styles.state} role="status">
        <span className={styles.wave} aria-hidden>
          <i />
          <i />
          <i />
          <i />
        </span>
        {doing}
      </span>
      <button className={styles.thread} title={t.backTip(name)} data-action="voice-call-thread" onClick={props.onThread}>
        <span className={styles.name}>{name}</span>
        <ArrowRight size={15} />
      </button>
      {call.phase === "live" && (
        <IconButton title={call.muted ? t.unmute : t.mute} aria-pressed={call.muted} data-action="voice-call-mute" onClick={props.onMute}>
          {call.muted ? <MicOff size={15} /> : <Mic size={15} />}
        </IconButton>
      )}
      <button className={styles.end} title={t.endTip} data-action="voice-call-end" onClick={props.onEnd}>
        <PhoneOff size={14} />
        {t.end}
      </button>
    </div>
  );
}
