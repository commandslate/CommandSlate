// Settings > Voice > Voice call: the switch that installs the call and turns
// it off again, where the install stands, and what it runs on. The main
// process keeps these choices (`main/voice/callService.ts`), not the engine's
// settings, so there is no Reset here.
import { useEffect, useState } from "react";

import { KOKORO_DEFAULT_VOICE, KOKORO_VOICES } from "../../../shared/kokoroVoices.ts";
import { PIPER_VOICES } from "../../../shared/piperVoices.ts";
import { VOICE_CALL_CLAUDE_MODELS, VOICE_CALL_MODELS, type VoiceCallStatus } from "../../../shared/voiceCall.ts";
import { l10n } from "../../l10n.ts";
import { formatBytes } from "../../lib/bytes.ts";
import { Button } from "../../ui/Button.tsx";
import { Confirm } from "../../ui/Confirm.tsx";
import { Field } from "../../ui/Field.tsx";
import { Progress } from "../../ui/Progress.tsx";
import { Select } from "../../ui/Select.tsx";
import { Switch } from "../../ui/Switch.tsx";
import { Note, Refusal } from "../../ui/Text.tsx";
import { configureVoiceCall, removeVoiceCall, retryVoiceCall, saveVoiceCallKey, signInVoiceCall, useVoiceCallSetup } from "../../voice/callSetup.ts";
import { SettingAdvanced, SettingBlock, SettingGroup, SettingRow } from "./SettingRow.tsx";

const t = l10n.voice.call.setup;

/** Blank is the default Kokoro voice. Of Piper's, a high-quality one starts speaking too late for a call. */
const VOICES = [
  ...KOKORO_VOICES.map((voice) => ({ value: voice.id === KOKORO_DEFAULT_VOICE ? "" : voice.id, label: t.voiceNatural(voice.label) })),
  ...PIPER_VOICES.filter((voice) => /-(low|medium)$/.test(voice.id)).map((voice) => ({ value: voice.id, label: t.voiceQuick(voice.label) })),
];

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

/** The sign-in belongs to Anthropic's CLI, so it is looked at afresh each time the row is shown. */
function ClaudeSignIn(props: { state: VoiceCallStatus["signIn"] }) {
  useEffect(() => void signInVoiceCall(false), []);
  if (props.state === "signedOut") {
    return (
      <Button data-action="voice-call-sign-in" onClick={() => void signInVoiceCall(true)}>
        {t.signInButton}
      </Button>
    );
  }
  return (
    <div data-part="voice-call-sign-in" data-state={props.state}>
      <Note>{props.state === "signedIn" ? t.signedIn : props.state === "signingIn" ? t.signInWaiting : t.signInUnavailable}</Note>
    </div>
  );
}

/** The key is typed in and saved; a saved one is only ever said to exist. */
function ClaudeKey(props: { saved: boolean }) {
  const [text, setText] = useState("");
  if (props.saved) {
    return (
      <>
        <Note>{t.keySaved}</Note>
        <Button data-action="voice-call-key-forget" onClick={() => void saveVoiceCallKey(null)}>
          {t.keyForget}
        </Button>
      </>
    );
  }
  const save = () => {
    if (!text.trim()) return;
    void saveVoiceCallKey(text.trim());
    setText("");
  };
  return (
    <>
      <Field type="password" autoComplete="off" spellCheck={false} aria-label={t.key} placeholder={t.keyPlaceholder} data-setting="voice-call-key" value={text} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => e.key === "Enter" && save()} />
      <Button data-action="voice-call-key-save" disabled={!text.trim()} onClick={save}>
        {t.keySave}
      </Button>
    </>
  );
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
          <SettingRow name={t.answer} about={t.answerAbout} words="claude anthropic api key sonnet haiku model llm local">
            <Select
              label={t.answer}
              value={settings.answer}
              options={[
                { value: "local", label: t.answers.local },
                { value: "claude", label: t.answers.claude },
              ]}
              onChange={(answer) => void configureVoiceCall({ answer: answer === "claude" ? "claude" : "local" })}
            />
          </SettingRow>
          {settings.answer === "local" ? (
            <SettingRow name={t.model} about={t.modelAbout} words="llm qwen llama">
              <Select label={t.model} value={settings.model} options={VOICE_CALL_MODELS.map((m) => ({ value: m.id, label: t.models[m.id] ?? m.id }))} onChange={(model) => void configureVoiceCall({ model })} />
            </SettingRow>
          ) : (
            <>
              <SettingRow name={t.claudeModel} about={t.claudeModelAbout} words="claude sonnet haiku anthropic">
                <Select label={t.claudeModel} value={settings.claudeModel} options={VOICE_CALL_CLAUDE_MODELS.map((id) => ({ value: id, label: t.claudeModels[id] ?? id }))} onChange={(claudeModel) => void configureVoiceCall({ claudeModel })} />
              </SettingRow>
              <SettingRow name={t.signIn} about={t.signInAbout} words="claude anthropic sign in login account oauth">
                <ClaudeSignIn state={status.signIn} />
              </SettingRow>
              <SettingRow name={t.key} about={t.keyAbout} words="claude anthropic api key secret">
                <ClaudeKey saved={status.keySet} />
              </SettingRow>
            </>
          )}
          <SettingRow name={t.voice} about={t.voiceAbout} words="piper kokoro speak natural robotic">
            <Select label={t.voice} value={settings.voice} options={VOICES} onChange={(voice) => void configureVoiceCall({ voice })} />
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
