// Settings > Voice > Voice call: the switch that installs the call and turns
// it off again, where the install stands, and what it runs on. The main
// process keeps these choices (`main/voice/callService.ts`), not the engine's
// settings, so there is no Reset here.
import { useEffect, useState } from "react";

import { PIPER_VOICES } from "../../../shared/piperVoices.ts";
import { VOICE_CALL_MODELS, type VoiceCallStatus } from "../../../shared/voiceCall.ts";
import { l10n } from "../../l10n.ts";
import { formatBytes } from "../../lib/bytes.ts";
import { Button } from "../../ui/Button.tsx";
import { Confirm } from "../../ui/Confirm.tsx";
import { Field } from "../../ui/Field.tsx";
import { Progress } from "../../ui/Progress.tsx";
import { Select } from "../../ui/Select.tsx";
import { Switch } from "../../ui/Switch.tsx";
import { Note, Refusal } from "../../ui/Text.tsx";
import { configureVoiceCall, removeVoiceCall, retryVoiceCall, useVoiceCallSetup } from "../../voice/callSetup.ts";
import { SettingAdvanced, SettingBlock, SettingGroup, SettingRow } from "./SettingRow.tsx";

const t = l10n.voice.call.setup;

/** A high-quality voice takes several times longer to start speaking, which a call cannot spare. */
const VOICES = PIPER_VOICES.filter((voice) => /-(low|medium)$/.test(voice.id));

function Installing(props: { status: VoiceCallStatus }) {
  const { step, received = 0, total = 0 } = props.status;
  const label = step ? t.steps[step] : "";
  // The agent's packages are counted, not weighed.
  const amount = step && step !== "agent" && total > 0 ? t.bytes(formatBytes(received), formatBytes(total)) : null;
  return (
    <SettingBlock name={label} about={amount ?? undefined}>
      <div data-part="voice-call-progress" data-step={step}>
        <Progress fraction={total > 0 ? received / total : null} label={label} />
      </div>
    </SettingBlock>
  );
}

function Port(props: { port: number }) {
  const [text, setText] = useState(String(props.port));
  useEffect(() => setText(String(props.port)), [props.port]);
  const save = () => {
    const port = Number(text);
    if (Number.isInteger(port) && port >= 1024 && port <= 65533 && port !== props.port) void configureVoiceCall({ port });
    else setText(String(props.port));
  };
  return <Field inputMode="numeric" aria-label={t.port} data-setting="voice-call-port" value={text} onChange={(e) => setText(e.target.value)} onBlur={save} onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()} />;
}

export function VoiceCallGroup() {
  const status = useVoiceCallSetup();
  const [removing, setRemoving] = useState(false);
  if (!status) return null;
  const { settings, state } = status;
  return (
    <SettingGroup title={t.title}>
      <SettingRow name={t.enable} about={t.enableAbout} words="voice call talk livekit hands free speak conversation local model">
        <Switch on={settings.enabled} label={t.enable} disabled={!status.supported} data-setting="voice-call" onChange={(enabled) => void configureVoiceCall({ enabled })} />
      </SettingRow>
      {!status.supported && (
        <SettingBlock>
          <Note>{t.unsupported}</Note>
        </SettingBlock>
      )}
      {state === "installing" && <Installing status={status} />}
      {state === "failed" && (
        <SettingBlock>
          <div data-part="voice-call-failed">
            <Refusal>{t.failed(status.error ?? "")}</Refusal>
          </div>
          <Button data-action="voice-call-retry" onClick={() => void retryVoiceCall()}>
            {t.retry}
          </Button>
        </SettingBlock>
      )}
      {(state === "ready" || state === "starting" || state === "running") && (
        <SettingBlock>
          <div data-part="voice-call-state" data-state={state}>
            <Note>{t.state[state]}</Note>
          </div>
        </SettingBlock>
      )}
      {settings.enabled && (
        <>
          <SettingRow name={t.model} about={t.modelAbout} words="llm qwen llama">
            <Select label={t.model} value={settings.model} options={VOICE_CALL_MODELS.map((m) => ({ value: m.id, label: t.models[m.id] ?? m.id }))} onChange={(model) => void configureVoiceCall({ model })} />
          </SettingRow>
          <SettingRow name={t.voice} about={t.voiceAbout} words="piper speak">
            <Select label={t.voice} value={settings.voice} options={[{ value: "", label: t.voiceDefault }, ...VOICES.map((voice) => ({ value: voice.id, label: voice.label }))]} onChange={(voice) => void configureVoiceCall({ voice })} />
          </SettingRow>
        </>
      )}
      {(settings.enabled || status.diskBytes > 0) && (
        <SettingAdvanced title={t.title}>
          {settings.enabled && (
            <SettingRow name={t.port} about={t.portAbout} words="livekit">
              <Port port={settings.port} />
            </SettingRow>
          )}
          {status.diskBytes > 0 && (
            <SettingRow name={t.removeName} about={t.removeAbout(formatBytes(status.diskBytes))}>
              <Button variant="danger" data-action="voice-call-remove" onClick={() => setRemoving(true)}>
                {t.remove}
              </Button>
            </SettingRow>
          )}
        </SettingAdvanced>
      )}
      {removing && <Confirm title={t.removeTitle} body={t.removeBody} action={t.remove} danger onConfirm={removeVoiceCall} onClose={() => setRemoving(false)} />}
    </SettingGroup>
  );
}
