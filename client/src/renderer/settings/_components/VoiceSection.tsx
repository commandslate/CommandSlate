// Settings > Voice: the read-aloud engine (Kokoro, or Piper off macOS) and its voice,
// that engine's voices to download, and dictation (the engine, words to skip, the
// microphone with its test and shortcut, and whisper.cpp's decode tuning
// while it is the engine). Downloads run in the main process; a finished one
// re-probes, so the new voice is selectable without a restart.
import { Download, Info, MicOff, RotateCcw, TriangleAlert, VolumeX, X, type LucideIcon } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";

import type { DictationEngine, DictationOptions, ReadAloudEngine, VoiceProbe } from "../../../shared/bridge.ts";
import { KOKORO_MODEL, KOKORO_MODEL_LICENCE, KOKORO_PREFIX, KOKORO_VOICES, voiceLicence, type VoiceLicence } from "../../../shared/kokoroVoices.ts";
import { PIPER_PREFIX, PIPER_VOICES } from "../../../shared/piperVoices.ts";
import { l10n } from "../../l10n.ts";
import { useSetting } from "../../lib/settings.ts";
import { setSetting, useStore } from "../../store.ts";
import { Button } from "../../ui/Button.tsx";
import { Checkbox } from "../../ui/Checkbox.tsx";
import { cx } from "../../ui/cx.ts";
import { Dialog, DialogBody } from "../../ui/Dialog.tsx";
import { IconButton } from "../../ui/IconButton.tsx";
import { Select } from "../../ui/Select.tsx";
import { Slider } from "../../ui/Slider.tsx";
import { Note } from "../../ui/Text.tsx";
import { Field } from "../../ui/Field.tsx";
import {
  DEFAULT_SKIP_WORDS,
  downloadModel,
  effectiveEngine,
  osPlatform,
  probeVoice,
  runtimeMissingReason,
  saveDictationOptions,
  useDictationOptions,
  useMicrophoneTest,
  useVoiceProbe,
  WHISPER_BOUNDS,
} from "../../voice/dictation.ts";
import { MicrophoneSelect } from "../../voice/MicrophoneSelect.tsx";
import { activeNeuralVoice, ENGINES, piperOffered, settingForVoice, upgradeBackend, useVoice, voiceUnavailable, unavailableDetail } from "../../voice/tts.ts";
import { ShortcutSetting } from "./KeyboardSection.tsx";
import { useDefaultOf, useSave } from "../_lib/useSave.ts";
import { SettingAdvanced, SettingBlock, SettingGroup, SettingRow } from "./SettingRow.tsx";
import styles from "./VoiceSection.module.scss";

const v = l10n.voice;

const bridge = window.commandslate;

/** A tinted notice with a glyph; danger tints it red. */
function Notice(props: { icon: LucideIcon; text: string; danger?: boolean; trailing?: ReactNode; part?: string }) {
  const Icon = props.icon;
  return (
    <div className={cx(styles.notice, props.danger && styles.danger)} data-part={props.part}>
      <Icon size={16} className={styles.noticeIcon} />
      <p className={styles.noticeText}>{props.text}</p>
      {props.trailing}
    </div>
  );
}

export function VoiceSection() {
  // The page is the board's voice panel, so it waits for a workspace.
  const open = useStore((s) => s.workspaceDir !== null);
  useEffect(() => {
    if (open) void upgradeBackend();
  }, [open]);
  if (!open) {
    return (
      <SettingGroup>
        <SettingBlock>
          <Note>{l10n.prefs.voiceNoWorkspace}</Note>
        </SettingBlock>
      </SettingGroup>
    );
  }
  return (
    <>
      <ListenGroup />
      <DictationGroups />
      {piperOffered() && <EngineAdvanced />}
    </>
  );
}

/** The engine that reads aloud: Kokoro on macOS, else the setting's. */
function useEngine(): ReadAloudEngine {
  const picked = useSetting("voiceEngine");
  return piperOffered() && picked === "piper" ? "piper" : "kokoro";
}

/** Which engine reads aloud, folded away: the voice list above follows it, and each engine keeps its own pick. */
function EngineAdvanced() {
  const engine = useEngine();
  const { save } = useSave();
  const reset = useDefaultOf(save)("voiceEngine");
  return (
    <SettingAdvanced changed={reset.changed}>
      <SettingGroup>
        <SettingRow name={v.speakWith} about={v.speakWithAbout} words="kokoro piper engine read aloud" {...reset}>
          <div data-part="voice-engine">
            <Select label={v.speakWith} value={engine} options={ENGINE_OPTIONS} onChange={(picked) => save("voiceEngine", picked)} />
          </div>
        </SettingRow>
      </SettingGroup>
    </SettingAdvanced>
  );
}

const engineOf = (id: string) => (id.startsWith(PIPER_PREFIX) ? v.enginePiper : v.engineKokoro);

const ENGINE_OPTIONS: { value: ReadAloudEngine; label: string; hint: string }[] = [
  { value: "kokoro", label: v.speakWithKokoro, hint: v.speakWithKokoroHint },
  { value: "piper", label: v.speakWithPiper, hint: v.speakWithPiperHint },
];

function ListenGroup() {
  const availability = useVoice((s) => s.availability);
  const voices = useVoice((s) => s.voices);
  const probe = useVoice((s) => s.probe);
  const engine = useEngine();
  const kokoroPick = useSetting("voiceId");
  const piperPick = useSetting("piperVoiceId");
  // Each engine keeps its own pick.
  const stored = engine === "piper" ? piperPick : kokoroPick;
  const noVoice = voiceUnavailable(availability);
  const picked = voices.some((voice) => voice.id === stored) ? stored : (voices[0]?.id ?? "");
  const active = activeNeuralVoice();
  const licence = active ? voiceLicence(active.id) : undefined;
  const found = probe?.[engine];
  return (
    <SettingGroup title={v.listen}>
      {noVoice && (
        <SettingBlock>
          {availability.neuralFailed ? (
            <Notice icon={VolumeX} danger part="voice-unavailable" text={v.unavailableFull(v.unavailableHeadline, unavailableDetail(availability))} />
          ) : (
            <Notice icon={Info} part="voice-missing" text={unavailableDetail(availability)} />
          )}
        </SettingBlock>
      )}
      <SettingBlock name={v.voice} words="read aloud speak tts">
        {voices.length === 0 ? (
          <p className={styles.muted}>{v.noVoices}</p>
        ) : (
          <div className={styles.wide} data-part="voice-select">
            <Select label={v.voice} value={picked} options={voices.map((voice) => ({ value: voice.id, label: voice.label, hint: engineOf(voice.id) }))} onChange={(id) => void setSetting(settingForVoice(id), id)} />
          </div>
        )}
        {/* CC BY and the corpora behind a voice ask for a credit wherever it is used. */}
        {licence?.attribution && (
          <p className={styles.credit} data-voice-credit>
            {v.credit(licence.attribution, licence.name)}
          </p>
        )}
      </SettingBlock>
      <MoreVoices
        engine={engine}
        installed={availability.neuralReady && availability.engine === engine ? (found?.onDisk ?? []) : []}
        onDisk={found?.onDisk ?? []}
        model={engine === "piper" || (probe?.kokoro.model ?? false)}
        unusable={!!found && !found.sidecar}
        logPath={probe?.logPath ?? ""}
      />
    </SettingGroup>
  );
}

/** One voice's download, by its key: progress (null before the size is known) or its failure. */
type Fetching = Record<string, { fraction: number | null } | { error: string }>;

/** A downloadable voice of either engine; [licence] is a Piper voice's own (Kokoro's is the model's). */
type CatalogVoice = { id: string; label: string; bytes: number; licence?: VoiceLicence };

const CATALOGS: Record<ReadAloudEngine, CatalogVoice[]> = {
  kokoro: KOKORO_VOICES.map((voice) => ({ id: voice.id, label: voice.label, bytes: voice.bytes })),
  piper: PIPER_VOICES.map((voice) => ({ id: voice.id, label: voice.label, bytes: voice.onnxBytes + voice.jsonBytes, licence: voice.licence })),
};

const MB = 1024 * 1024;

function MoreVoices(props: { engine: ReadAloudEngine; installed: string[]; onDisk: string[]; model: boolean; unusable: boolean; logPath: string }) {
  const { engine } = props;
  const { prefix } = ENGINES[engine];
  const [fetching, setFetching] = useState<Fetching>({});
  const [open, setOpen] = useState(false);
  const toDownload = CATALOGS[engine].filter((voice) => !props.installed.includes(voice.id));
  // Kokoro's shared model downloads with its first voice; a Piper voice is its own model.
  const modelInstalled = props.model || props.installed.length > 0;
  // On disk but not offered: the engine is missing, so a fresh download would not help.
  const unaccounted = props.onDisk.filter((id) => !props.installed.includes(id));
  const reason =
    unaccounted.length === 0
      ? null
      : props.unusable
        ? v.sidecarMissing(osPlatform() === "win32" ? "tool/build_kokoro_synth.ps1" : "tool/build_kokoro_synth.sh")
        : (engine === "piper" ? v.piperLoadFailed : v.kokoroLoadFailed)(props.logPath);

  useEffect(
    () =>
      bridge.onEvent((event) => {
        if (event.type !== "voiceDownload" || !(event.key.startsWith(KOKORO_PREFIX) || event.key.startsWith(PIPER_PREFIX))) return;
        setFetching((was) => (was[event.key] && "fraction" in was[event.key]! ? { ...was, [event.key]: { fraction: event.total ? event.received / event.total : null } } : was));
      }),
    [],
  );

  const download = async (voice: CatalogVoice) => {
    const key = `${prefix}${voice.id}`;
    setFetching((was) => ({ ...was, [key]: { fraction: null } }));
    const error = await bridge.voiceDownload(key, { kind: engine, voiceId: voice.id });
    if (error) return setFetching((was) => ({ ...was, [key]: { error: v.downloadFailed(error) } }));
    await upgradeBackend();
    setFetching((was) => {
      const { [key]: _, ...rest } = was;
      return rest;
    });
  };

  const active = Object.entries(fetching).filter(([key, state]) => key.startsWith(prefix) && "fraction" in state).length;
  const about =
    toDownload.length === 0 ? v.allInstalled : active > 0 ? v.voicesDownloading(active) : (engine === "piper" ? v.piperVoicesToDownload : v.voicesToDownload)(toDownload.length);
  const title = engine === "piper" ? v.morePiperVoices : v.moreVoices;

  // The voices open in a dialog, so the page stays short; downloads carry on with it closed.
  return (
    <SettingRow name={title} about={about}>
      {toDownload.length > 0 && (
        <Button data-action="browse-voices" onClick={() => setOpen(true)}>
          <Download size={15} />
          {v.browseVoices}
        </Button>
      )}
      {open && toDownload.length > 0 && (
        <Dialog title={title} onClose={() => setOpen(false)}>
          <DialogBody>
            {v.downloadedOnce} {engine === "piper" ? v.piperEachVoice : (modelInstalled ? v.kokoroModelInstalled : v.kokoroModelPending)((KOKORO_MODEL.bytes / MB).toFixed(0))}
          </DialogBody>
          <VoiceList engine={engine} toDownload={toDownload} fetching={fetching} onDisk={props.onDisk} modelInstalled={modelInstalled} reason={reason} download={download} />
        </Dialog>
      )}
    </SettingRow>
  );
}

/** The voices not yet installed, each with its download, progress or failure. */
function VoiceList(props: {
  engine: ReadAloudEngine;
  toDownload: CatalogVoice[];
  fetching: Fetching;
  onDisk: string[];
  modelInstalled: boolean;
  reason: string | null;
  download: (voice: CatalogVoice) => Promise<void>;
}) {
  const { engine, fetching, modelInstalled, reason, download } = props;
  const kokoro = engine === "kokoro";
  return (
    <div className={styles.voiceList} data-part="voice-downloads">
      <div className={styles.eyebrow}>{kokoro ? v.kokoroHeading : v.piperHeading}</div>
      {kokoro && <div className={cx(styles.licence, styles.listLicence)}>{v.licenceLine(KOKORO_MODEL_LICENCE.name, KOKORO_MODEL_LICENCE.attribution ?? "")}</div>}
      {props.toDownload.map((voice) => {
            const key = `${ENGINES[engine].prefix}${voice.id}`;
            const state = fetching[key];
            const downloading = !!state && "fraction" in state;
            const onDiskUnusable = props.onDisk.includes(voice.id);
            const withModel = kokoro && !modelInstalled;
            const size = withModel ? ((voice.bytes + KOKORO_MODEL.bytes) / MB).toFixed(0) : (voice.bytes / MB).toFixed(kokoro ? 1 : 0);
            return (
              <div key={voice.id} className={styles.voiceRow} data-voice={voice.id}>
                <div className={styles.voiceWords}>
                  <div className={cx(styles.voiceName, onDiskUnusable && styles.faded)}>{voice.label}</div>
                  <div className={styles.tiny}>{onDiskUnusable ? v.downloadedUnusable : withModel ? v.sizeMbWithModel(size) : v.sizeMb(size)}</div>
                  {voice.licence && <div className={styles.tiny}>{voice.licence.attribution ? v.licenceLine(voice.licence.name, voice.licence.attribution) : v.licenceOnly(voice.licence.name)}</div>}
                  {onDiskUnusable && reason && <div className={cx(styles.tiny, styles.dangerText)}>{reason}</div>}
                  {downloading && <Progress fraction={state.fraction} />}
                  {state && "error" in state && <div className={cx(styles.tiny, styles.dangerText)}>{state.error}</div>}
                </div>
                {downloading ? (
                  <IconButton title={v.cancelDownload} aria-label={v.cancelDownload} data-action="cancel-voice" onClick={() => bridge.voiceCancelDownload(key)}>
                    <X size={14} />
                  </IconButton>
                ) : onDiskUnusable ? (
                  <TriangleAlert size={16} className={styles.warn} />
                ) : (
                  <IconButton title={v.downloadVoice(voice.label)} aria-label={v.downloadVoice(voice.label)} data-action="download-voice" onClick={() => void download(voice)}>
                    <Download size={14} />
                  </IconButton>
                )}
              </div>
            );
          })}
    </div>
  );
}

/** A thin bar; a null fraction runs without a known end. */
function Progress(props: { fraction: number | null }) {
  return (
    <div className={styles.progress} role="progressbar" aria-valuenow={props.fraction === null ? undefined : Math.round(props.fraction * 100)}>
      <div className={cx(styles.progressFill, props.fraction === null && styles.indeterminate)} style={props.fraction === null ? undefined : { width: `${props.fraction * 100}%` }} />
    </div>
  );
}

const threadsHelp = (n: number) => (n <= 2 ? v.threadsGentle(n) : n <= 6 ? v.threadsBalanced(n) : v.threadsFastest(n));
const beamHelp = (n: number) => (n <= 1 ? v.beamQuick(n) : n <= 5 ? v.beamBalanced(n) : v.beamAccurate(n));

/** Dictation: the engine and its words to skip, the input, then whisper.cpp's tuning while it is the engine. */
function DictationGroups() {
  const options = useDictationOptions();
  const probe = useVoiceProbe();
  const engine = effectiveEngine(options, probe);
  useEffect(() => void probeVoice().catch(() => undefined), []);
  const mac = osPlatform() === "darwin";
  const appleReason = probe && !probe.apple.available ? (probe.apple.helper ? (probe.apple.reason ?? v.appleUnavailable) : probe.whisper.packaged ? v.appleHelperMissingInstalled : v.appleHelperMissingCheckout) : null;
  const engines: { value: DictationEngine; label: string; hint?: string }[] = [
    { value: "off", label: v.engineOff },
    ...(mac ? [{ value: "apple" as const, label: v.engineApple, hint: appleReason ? v.engineAppleUnavailable(appleReason) : v.engineAppleHint }] : []),
    { value: "whisper", label: v.engineWhisper, hint: v.engineWhisperHint },
  ];
  return (
    <>
      <SettingGroup title={v.dictation}>
        {engine === "off" && (
          <SettingBlock>
            <Notice icon={MicOff} text={v.dictationOffNotice} part="dictation-off" />
          </SettingBlock>
        )}
        {engine === "apple" && appleReason && (
          <SettingBlock>
            <Notice icon={MicOff} danger text={v.appleUnavailableHere(appleReason)} part="dictation-reason" />
          </SettingBlock>
        )}
        {engine === "whisper" && <WhisperStatus probe={probe} />}
        <SettingRow name={v.transcribeWith} about={v.transcribeWithAbout}>
          <div data-part="dictation-engine">
            <Select label={v.transcribeWith} value={engine} options={engines} onChange={(picked) => void saveDictationOptions({ ...options, engine: picked })} />
          </div>
        </SettingRow>
        {engine !== "off" && <SkipWords options={options} />}
      </SettingGroup>
      {engine !== "off" && (
        <SettingGroup title={v.input}>
          <SettingBlock name={v.microphone}>
            <MicrophoneSelect />
          </SettingBlock>
          <MicrophoneTest options={options} />
          <ShortcutSetting action="dictate" name={v.dictateShortcut} about={v.dictateShortcutAbout} />
        </SettingGroup>
      )}
      {engine === "whisper" && <WhisperTuning options={options} />}
    </>
  );
}

/** The skip list as one comma-separated line, saved when the field is left. */
function SkipWords(props: { options: DictationOptions }) {
  const saved = props.options.skipWords.join(", ");
  const [draft, setDraft] = useState(saved);
  useEffect(() => setDraft(saved), [saved]);
  const commit = () => {
    const words = [...new Set(draft.split(",").map((w) => w.trim()).filter(Boolean))];
    if (words.join(", ") !== saved) void saveDictationOptions({ ...props.options, skipWords: words });
    else setDraft(saved);
  };
  const isDefault = saved === DEFAULT_SKIP_WORDS.join(", ");
  return (
    <SettingBlock name={v.skipWords} about={v.skipWordsAbout}>
      <div className={styles.skipRow}>
        <Field
          className={styles.skipField}
          value={draft}
          placeholder={v.skipWordsPlaceholder}
          aria-label={v.skipWords}
          data-part="skip-words"
          onChange={(e) => setDraft(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
        />
        {!isDefault && (
          <IconButton title={v.skipWordsReset} aria-label={v.skipWordsReset} data-action="reset-skip-words" onClick={() => void saveDictationOptions({ ...props.options, skipWords: DEFAULT_SKIP_WORDS })}>
            <RotateCcw size={14} />
          </IconButton>
        )}
      </div>
    </SettingBlock>
  );
}

/** Opens the chosen mic and shows its level, so a dead or muted one shows before a take. */
function MicrophoneTest(props: { options: DictationOptions }) {
  const test = useMicrophoneTest(props.options);
  const live = test.level !== null;
  return (
    <SettingRow name={v.testMicrophone} about={test.problem?.message ?? v.testMicrophoneAbout}>
      <div className={styles.meter} role="meter" aria-label={v.testLevel} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round((test.level ?? 0) * 100)} data-part="mic-level">
        <div className={styles.meterFill} style={{ width: `${(test.level ?? 0) * 100}%` }} />
      </div>
      <Button data-action="test-mic" onClick={live ? test.stop : test.start}>
        {live ? v.testStop : v.testStart}
      </Button>
    </SettingRow>
  );
}

/** whisper.cpp's runtime and model: what is missing, with the model's download. */
function WhisperStatus(props: { probe: VoiceProbe | null }) {
  const [progress, setProgress] = useState<number | null>(null);
  const runtime = props.probe?.whisper.runtime ?? true;
  const modelMissing = !!props.probe && runtime && !props.probe.whisper.model;
  const reason = !props.probe ? null : !runtime ? runtimeMissingReason(osPlatform(), props.probe.whisper.packaged) : modelMissing ? v.modelMissing : null;

  const download = async () => {
    setProgress(0);
    // A failure leaves the notice saying the model is missing.
    await downloadModel((fraction) => setProgress(fraction));
    setProgress(null);
    await probeVoice();
  };

  // Nothing to say while whisper.cpp is ready.
  if (!reason) return null;
  return (
    <SettingBlock>
      <Notice icon={MicOff} danger={!modelMissing} text={reason} part="dictation-reason" />
      {modelMissing && (
          <>
            <Notice
              icon={Download}
              text={progress === null ? v.modelSize : v.modelDownloading(Math.round(progress * 100))}
              part="model-download"
              trailing={
                <Button disabled={progress !== null} data-action="download-model" onClick={() => void download()}>
                  {progress === null ? v.download : v.downloadingButton}
                </Button>
              }
            />
            {progress !== null && <Progress fraction={progress} />}
          </>
        )}
    </SettingBlock>
  );
}

/** whisper.cpp's decode tuning, shown only while it is the engine. */
function WhisperTuning(props: { options: DictationOptions }) {
  const { options } = props;
  return (
    <SettingGroup title={v.whisperTuning}>
      <SettingBlock about={v.whisperTuningAbout} />
      <SettingBlock name={v.threads} about={threadsHelp(options.threads)}>
        <Slider
          label={String(options.threads)}
          min={WHISPER_BOUNDS.minThreads}
          max={WHISPER_BOUNDS.maxThreads}
          step={1}
          value={options.threads}
          data-dial="threads"
          onChange={(n) => void saveDictationOptions({ ...options, threads: Math.round(n) })}
        />
      </SettingBlock>
      <SettingBlock name={v.beamSize} about={beamHelp(options.beamSize)}>
        <Slider
          label={String(options.beamSize)}
          min={WHISPER_BOUNDS.minBeamSize}
          max={WHISPER_BOUNDS.maxBeamSize}
          step={1}
          value={options.beamSize}
          data-dial="beam"
          onChange={(n) => void saveDictationOptions({ ...options, beamSize: Math.round(n) })}
        />
      </SettingBlock>
      <SettingBlock>
        <Checkbox checked={options.temperatureFallback} data-action="retry-decode" onChange={(on) => void saveDictationOptions({ ...options, temperatureFallback: on })}>
          {v.retryDecode}
        </Checkbox>
        <Checkbox checked={options.suppressNonSpeech} data-action="suppress-non-speech" onChange={(on) => void saveDictationOptions({ ...options, suppressNonSpeech: on })}>
          {v.suppressNonSpeech}
        </Checkbox>
      </SettingBlock>
    </SettingGroup>
  );
}
