// Settings > Voice > Voice call: the switch that installs the call and turns
// it off again, where the install stands, and what it runs on: one choice
// of setup, what that still needs from the operator and the voice, with each
// part's own choice under Advanced. The main
// process keeps these choices (`main/voice/callService.ts`), not the engine's
// settings, so there is no Reset here.
import { useEffect, useState } from "react";

import { KOKORO_DEFAULT_VOICE, KOKORO_VOICES } from "../../../shared/kokoroVoices.ts";
import { VOICE_CALL_CLAUDE_MODELS, VOICE_CALL_MODELS, VOICE_CALL_PIPER_VOICES, type VoiceCallKeyService, type VoiceCallStatus } from "../../../shared/voiceCall.ts";
import { l10n } from "../../l10n.ts";
import { formatBytes } from "../../lib/bytes.ts";
import { Button } from "../../ui/Button.tsx";
import { Confirm } from "../../ui/Confirm.tsx";
import { Field } from "../../ui/Field.tsx";
import { Progress } from "../../ui/Progress.tsx";
import { Select } from "../../ui/Select.tsx";
import { Switch } from "../../ui/Switch.tsx";
import { Note, Refusal } from "../../ui/Text.tsx";
import { configureVoiceCall, refreshVoiceCall, removeVoiceCall, retryVoiceCall, saveVoiceCallKey, signInVoiceCall, useVoiceCallSetup } from "../../voice/callSetup.ts";
import { SettingAdvanced, SettingBlock, SettingGroup, SettingRow } from "./SettingRow.tsx";

const t = l10n.voice.call.setup;

/** Blank is the default Kokoro voice. */
const VOICES = [
  ...KOKORO_VOICES.map((voice) => ({ value: voice.id === KOKORO_DEFAULT_VOICE ? "" : voice.id, label: t.voiceNatural(voice.label) })),
  ...VOICE_CALL_PIPER_VOICES.map((voice) => ({ value: voice.id, label: t.voiceQuick(voice.label) })),
];

/** The account's voices, and the chosen one even before ElevenLabs has listed it. */
function elevenOptions(voices: VoiceCallStatus["elevenVoices"], chosen: string) {
  const options = voices.map((voice) => ({ value: voice.id, label: voice.name }));
  return chosen && !voices.some((voice) => voice.id === chosen) ? [{ value: chosen, label: t.elevenVoiceChosen }, ...options] : options;
}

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
function ApiKey(props: { service: VoiceCallKeyService; saved: boolean; label: string; placeholder: string }) {
  const [text, setText] = useState("");
  if (props.saved) {
    return (
      <>
        <Note>{t.keySaved}</Note>
        <Button data-action="voice-call-key-forget" data-service={props.service} onClick={() => void saveVoiceCallKey(null, props.service)}>
          {t.keyForget}
        </Button>
      </>
    );
  }
  const save = () => {
    if (!text.trim()) return;
    void saveVoiceCallKey(text.trim(), props.service);
    setText("");
  };
  return (
    <>
      <Field type="password" autoComplete="off" spellCheck={false} aria-label={props.label} placeholder={props.placeholder} data-setting="voice-call-key" data-service={props.service} value={text} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => e.key === "Enter" && save()} />
      <Button data-action="voice-call-key-save" data-service={props.service} disabled={!text.trim()} onClick={save}>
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
  const claude = settings.answer === "claude";
  const eleven = settings.speak === "elevenlabs" || settings.hear === "elevenlabs";
  // One choice stands for the three: everything here, or Claude answering and ElevenLabs speaking. Any other mix is made under Advanced.
  const setup = !claude && !eleven ? "free" : claude && settings.speak === "elevenlabs" ? "best" : "custom";
  // Signing in is offered where Anthropic's CLI is; the key stands in its place where it is not, or once one is saved.
  const canSignIn = status.signIn !== "unavailable";
  const keyUpFront = !canSignIn || status.keySet;
  const needsClaude = claude && !status.keySet && status.signIn !== "signedIn";
  const needsEleven = eleven && !status.speakKeySet;
  const claudeKey = (
    <SettingRow name={t.key} about={canSignIn ? t.keyAbout : t.keyOnlyAbout} words="claude anthropic api key secret">
      <ApiKey service="claude" saved={status.keySet} label={t.key} placeholder={t.keyPlaceholder} />
    </SettingRow>
  );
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
          <SettingRow name={t.setup} about={t.setupAbout} words="free local private best quality claude anthropic elevenlabs eleven labs preset">
            <Select
              label={t.setup}
              value={setup}
              options={[{ value: "free", label: t.setups.free }, { value: "best", label: t.setups.best }, ...(setup === "custom" ? [{ value: "custom", label: t.setups.custom }] : [])]}
              onChange={(next) => next !== "custom" && void configureVoiceCall(next === "best" ? { answer: "claude", speak: "elevenlabs" } : { answer: "local", hear: "local", speak: "local" })}
            />
          </SettingRow>
          {(needsClaude || needsEleven) && (
            <SettingBlock>
              <div data-part="voice-call-needs">
                <Note>{needsClaude && needsEleven ? (canSignIn ? t.needs.both : t.needs.bothKeys) : needsClaude ? (canSignIn ? t.needs.claude : t.needs.claudeKey) : t.needs.eleven}</Note>
              </div>
            </SettingBlock>
          )}
          {claude && canSignIn && (
            <SettingRow name={t.signIn} about={t.signInAbout} words="claude anthropic sign in login account oauth">
              <ClaudeSignIn state={status.signIn} />
            </SettingRow>
          )}
          {claude && keyUpFront && claudeKey}
          {eleven && (
            <SettingRow name={t.elevenKey} about={t.elevenKeyAbout} words="elevenlabs eleven labs api key secret">
              <ApiKey service="elevenlabs" saved={status.speakKeySet} label={t.elevenKey} placeholder={t.elevenKeyPlaceholder} />
            </SettingRow>
          )}
          {settings.speak === "local" ? (
            <SettingRow name={t.voice} about={t.voiceAbout} words="piper kokoro speak natural robotic">
              <Select label={t.voice} value={settings.voice} options={VOICES} onChange={(voice) => void configureVoiceCall({ voice })} />
            </SettingRow>
          ) : (
            <SettingRow name={t.elevenVoice} about={t.elevenVoiceAbout} words="elevenlabs eleven labs voice">
              {/* Opening the list reads the account's voices again, so one just added there is in it. */}
              <span style={{ display: "contents" }} onPointerDownCapture={refreshVoiceCall} onFocusCapture={refreshVoiceCall}>
                <Select
                  search
                  label={t.elevenVoice}
                  value={settings.elevenVoice}
                  options={[{ value: "", label: t.elevenVoiceDefault }, ...elevenOptions(status.elevenVoices, settings.elevenVoice)]}
                  onChange={(elevenVoice) => void configureVoiceCall({ elevenVoice })}
                />
              </span>
            </SettingRow>
          )}
          {settings.speak === "elevenlabs" && status.elevenRefusal && (
            <SettingBlock>
              <div data-part="voice-call-eleven-refusal" data-why={status.elevenRefusal}>
                <Refusal>{t.elevenRefusals[status.elevenRefusal]}</Refusal>
              </div>
            </SettingBlock>
          )}
        </>
      )}
      {(settings.enabled || status.diskBytes > 0) && (
        <SettingAdvanced title={t.title}>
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
              {claude ? (
                <>
                  <SettingRow name={t.claudeModel} about={t.claudeModelAbout} words="claude sonnet haiku anthropic">
                    <Select label={t.claudeModel} value={settings.claudeModel} options={VOICE_CALL_CLAUDE_MODELS.map((id) => ({ value: id, label: t.claudeModels[id] ?? id }))} onChange={(claudeModel) => void configureVoiceCall({ claudeModel })} />
                  </SettingRow>
                  {!keyUpFront && claudeKey}
                </>
              ) : (
                <SettingRow name={t.model} about={t.modelAbout} words="llm qwen llama">
                  <Select label={t.model} value={settings.model} options={VOICE_CALL_MODELS.map((m) => ({ value: m.id, label: t.models[m.id] ?? m.id }))} onChange={(model) => void configureVoiceCall({ model })} />
                </SettingRow>
              )}
              <SettingRow name={t.hear} about={t.hearAbout} words="elevenlabs eleven labs hear listen transcribe accuracy speech to text stt whisper">
                <Select
                  label={t.hear}
                  value={settings.hear}
                  options={[
                    { value: "local", label: t.hears.local },
                    { value: "elevenlabs", label: t.hears.elevenlabs },
                  ]}
                  onChange={(hear) => void configureVoiceCall({ hear: hear === "elevenlabs" ? "elevenlabs" : "local" })}
                />
              </SettingRow>
              <SettingRow name={t.speak} about={t.speakAbout} words="elevenlabs eleven labs voice expressive api key speech tts">
                <Select
                  label={t.speak}
                  value={settings.speak}
                  options={[
                    { value: "local", label: t.speaks.local },
                    { value: "elevenlabs", label: t.speaks.elevenlabs },
                  ]}
                  onChange={(speak) => void configureVoiceCall({ speak: speak === "elevenlabs" ? "elevenlabs" : "local" })}
                />
              </SettingRow>
              {settings.speak === "elevenlabs" && (
                <SettingRow name={t.elevenDelivery} about={t.elevenDeliveryAbout} words="elevenlabs eleven labs emotion expressive feeling tone stability style">
                  <Select
                    label={t.elevenDelivery}
                    value={settings.elevenDelivery}
                    options={[
                      { value: "expressive", label: t.elevenDeliveries.expressive },
                      { value: "natural", label: t.elevenDeliveries.natural },
                      { value: "steady", label: t.elevenDeliveries.steady },
                    ]}
                    onChange={(delivery) => void configureVoiceCall({ elevenDelivery: delivery === "natural" || delivery === "steady" ? delivery : "expressive" })}
                  />
                </SettingRow>
              )}
              <SettingRow name={t.port} about={t.portAbout} words="livekit">
                <Port port={settings.port} />
              </SettingRow>
            </>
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
