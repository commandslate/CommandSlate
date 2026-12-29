// The bottom bar while a voice call is up: what the voice agent is doing, the
// microphone's mute and the hang-up, wherever in the app the operator has
// gone. A call starts from its thread's composer (`CallButton`).
import { Mic, MicOff, PhoneOff } from "lucide-react";

import { l10n } from "../l10n.ts";
import { Dot, type DotState } from "../ui/Dot.tsx";
import { endCall, toggleMute, useCall, type AgentActivity } from "./call.ts";

const LIGHT: Record<AgentActivity, DotState> = { joining: "waiting", listening: "done", thinking: "working", speaking: "working" };

export function CallSegment(props: { className?: string }) {
  const call = useCall();
  const t = l10n.voice.call;
  if (call.phase === "idle") return null;
  return (
    <>
      <span className={props.className} data-part="voice-call-state" role="status">
        <Dot state={call.phase === "connecting" ? "waiting" : LIGHT[call.agent]} />
        {call.phase === "connecting" ? t.connecting : t.agent[call.agent]}
      </span>
      {call.phase === "live" && (
        <button className={props.className} title={call.muted ? t.unmute : t.mute} aria-pressed={call.muted} data-action="voice-call-mute" onClick={() => void toggleMute()}>
          {call.muted ? <MicOff size={12} /> : <Mic size={12} />}
        </button>
      )}
      <button className={props.className} title={t.endTip} data-action="voice-call-end" onClick={endCall}>
        <PhoneOff size={12} />
        {t.end}
      </button>
    </>
  );
}
