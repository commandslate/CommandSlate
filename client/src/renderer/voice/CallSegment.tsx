// The bottom bar's voice call: start one, and while it runs, what the agent
// is doing, the microphone's mute and the hang-up.
import { Mic, MicOff, Phone, PhoneOff } from "lucide-react";

import { l10n } from "../l10n.ts";
import { Dot, type DotState } from "../ui/Dot.tsx";
import { endCall, startCall, toggleMute, useCall, type AgentActivity } from "./call.ts";
import { useVoiceCallSetup } from "./callSetup.ts";

const LIGHT: Record<AgentActivity, DotState> = { joining: "waiting", listening: "done", thinking: "working", speaking: "working" };

export function CallSegment(props: { className?: string }) {
  const call = useCall();
  const setup = useVoiceCallSetup();
  const t = l10n.voice.call;
  // Off until the operator turns it on in Settings > Voice.
  if (!setup?.settings.enabled) return null;
  if (call.phase === "idle") {
    return (
      <button className={props.className} title={call.problem ? (call.detail ?? t.problems[call.problem]) : t.startTip} data-action="voice-call" onClick={() => void startCall()}>
        <Phone size={12} />
        {call.problem ? t.problemShort[call.problem] : t.start}
      </button>
    );
  }
  if (call.phase === "connecting") {
    return (
      <button className={props.className} title={t.endTip} data-action="voice-call-end" onClick={endCall}>
        <Dot state="waiting" />
        {t.connecting}
      </button>
    );
  }
  return (
    <>
      <span className={props.className} data-part="voice-call-state" role="status">
        <Dot state={LIGHT[call.agent]} />
        {t.agent[call.agent]}
      </span>
      <button className={props.className} title={call.muted ? t.unmute : t.mute} aria-pressed={call.muted} data-action="voice-call-mute" onClick={() => void toggleMute()}>
        {call.muted ? <MicOff size={12} /> : <Mic size={12} />}
      </button>
      <button className={props.className} title={t.endTip} data-action="voice-call-end" onClick={endCall}>
        <PhoneOff size={12} />
        {t.end}
      </button>
    </>
  );
}
