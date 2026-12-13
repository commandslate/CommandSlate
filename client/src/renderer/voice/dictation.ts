// Local push-to-talk dictation (`DictationController`): the microphone is
// captured here and the main process transcribes the take, with Apple Speech
// (macOS 26+) or whisper.cpp, whose model downloads on first use. No audio or
// transcript leaves the machine. One engine serves every field; a field holds
// it through its own session, and only the session that started a take can
// stop it or receive its text.
import { useEffect, useMemo, useState, useSyncExternalStore } from "react";

import type { DictationEngine, DictationOptions, VoiceProbe } from "../../shared/bridge.ts";
import { l10n } from "../l10n.ts";
import { triggered, triggeredByMouse } from "../lib/keybindings.ts";
import { CAPABILITIES, getState, setSetting, subscribeStore } from "../store.ts";
import { micProblem, runtimeMissingReason, type DictationFix, type DictationProblem } from "./problems.ts";
import { DEFAULT_SKIP_WORDS, stripSkipWords } from "./skipWords.ts";

const bridge = window.commandslate;

export type DictationState = "idle" | "starting" | "downloadingModel" | "recording" | "transcribing" | "error" | "unavailable";

/** The dictation settings' bounds, so a control never offers a value whisper rejects. */
export const WHISPER_BOUNDS = { minThreads: 1, maxThreads: 16, minBeamSize: 1, maxBeamSize: 8, minNoSpeech: 0.1, maxNoSpeech: 0.9 };

export { DEFAULT_SKIP_WORDS } from "./skipWords.ts";

const DEFAULT_OPTIONS: DictationOptions = {
  skipWords: DEFAULT_SKIP_WORDS,
  threads: 4,
  beamSize: 5,
  temperatureFallback: true,
  suppressNonSpeech: false,
  noSpeechThreshold: 0.6,
  initialPrompt: "",
};

const ENGINES: DictationEngine[] = ["off", "apple", "whisper"];

/** The engine a take uses: the chosen one, else Apple Speech where this Mac has it, else whisper.cpp. */
export function effectiveEngine(options: DictationOptions, probe: Pick<VoiceProbe, "apple"> | null): DictationEngine {
  // A choice synced from a Mac means nothing elsewhere.
  if (options.engine === "apple" && osPlatform() !== "darwin") return "whisper";
  if (options.engine) return options.engine;
  return probe?.apple.available ? "apple" : "whisper";
}

/** The probe's last answer, so a mic can hide at once when dictation is off. */
let lastProbe: VoiceProbe | null = null;
const probeListeners = new Set<() => void>();

/** Asks the main process again, and tells every `useVoiceProbe`. */
export async function probeVoice(): Promise<VoiceProbe> {
  const probe = await bridge.voiceProbe();
  lastProbe = probe;
  for (const listener of probeListeners) listener();
  return probe;
}

/** The last probe, re-read when one lands; null before the first. */
export function useVoiceProbe(): VoiceProbe | null {
  const probe = useSyncExternalStore(
    (listener) => {
      probeListeners.add(listener);
      return () => probeListeners.delete(listener);
    },
    () => lastProbe,
  );
  useEffect(() => {
    if (!lastProbe) void probeVoice().catch(() => undefined);
  }, []);
  return probe;
}

/** The engine in effect, re-rendering when the setting or the probe changes. */
export function useDictationEngine(): DictationEngine {
  const engine = effectiveEngine(useDictationOptions(), useVoiceProbe());
  // Dictation records in the app's main process; a browser tab shows no mic.
  return CAPABILITIES.voice ? engine : "off";
}

/** The cancel key of the speech model's download. */
const MODEL_KEY = "whisper-model";

const clamp = (v: unknown, fallback: number, lo: number, hi: number, int: boolean) => {
  const n = typeof v === "number" && Number.isFinite(v) ? (int ? Math.trunc(v) : v) : fallback;
  return Math.min(hi, Math.max(lo, n));
};

/** Every field type-tested, so one bad field keeps its default. */
function dictationOptionsOf(stored: unknown): DictationOptions {
  const j = stored && typeof stored === "object" && !Array.isArray(stored) ? (stored as Record<string, unknown>) : {};
  const d = DEFAULT_OPTIONS;
  const text = (v: unknown) => (typeof v === "string" && v ? v : undefined);
  const options: DictationOptions = {
    ...(ENGINES.includes(j.engine as DictationEngine) ? { engine: j.engine as DictationEngine } : {}),
    skipWords: Array.isArray(j.skipWords) ? j.skipWords.filter((w): w is string => typeof w === "string" && w.trim() !== "").map((w) => w.trim()) : d.skipWords,
    threads: clamp(j.threads, d.threads, WHISPER_BOUNDS.minThreads, WHISPER_BOUNDS.maxThreads, true),
    beamSize: clamp(j.beamSize, d.beamSize, WHISPER_BOUNDS.minBeamSize, WHISPER_BOUNDS.maxBeamSize, true),
    temperatureFallback: typeof j.temperatureFallback === "boolean" ? j.temperatureFallback : d.temperatureFallback,
    suppressNonSpeech: typeof j.suppressNonSpeech === "boolean" ? j.suppressNonSpeech : d.suppressNonSpeech,
    noSpeechThreshold: clamp(j.noSpeechThreshold, d.noSpeechThreshold, WHISPER_BOUNDS.minNoSpeech, WHISPER_BOUNDS.maxNoSpeech, false),
    initialPrompt: typeof j.initialPrompt === "string" ? j.initialPrompt : d.initialPrompt,
  };
  const id = text(j.inputDeviceId);
  const label = text(j.inputDeviceLabel);
  if (id) options.inputDeviceId = id;
  if (label) options.inputDeviceLabel = label;
  return options;
}

export const dictationOptions = () => dictationOptionsOf(getState().settings.dictation);

/** `toJson`: the device keys only when set. */
export function saveDictationOptions(options: DictationOptions): Promise<void> {
  const { inputDeviceId, inputDeviceLabel, ...rest } = options;
  return setSetting("dictation", { ...rest, ...(inputDeviceId ? { inputDeviceId } : {}), ...(inputDeviceLabel ? { inputDeviceLabel } : {}) });
}

/** The settings' `dictation`, re-read when it changes. */
export function useDictationOptions(): DictationOptions {
  const stored = useSyncExternalStore(subscribeStore, () => getState().settings.dictation);
  return useMemo(() => dictationOptionsOf(stored), [stored]);
}

// --- Devices ----------------------------------------------------------------

export type InputDevice = { id: string; label: string };

/** Attached capture devices, without the browser's aliases for the default. Never throws. */
export async function listInputDevices(): Promise<InputDevice[]> {
  try {
    const devices = await navigator.mediaDevices.enumerateDevices();
    return devices.filter((d) => d.kind === "audioinput" && d.deviceId !== "default" && d.deviceId !== "communications" && d.deviceId).map((d) => ({ id: d.deviceId, label: d.label }));
  } catch {
    return [];
  }
}

/**
 * The stored device when it is attached, else null for the system default; the
 * saved choice is left alone. A device saved by another client carries another
 * id for the same mic, so its last-known name matches too.
 */
export function attachedDevice(options: DictationOptions, devices: InputDevice[]): InputDevice | null {
  const id = options.inputDeviceId;
  if (!id) return null;
  return devices.find((d) => d.id === id) ?? (options.inputDeviceLabel ? (devices.find((d) => d.label === options.inputDeviceLabel) ?? null) : null);
}

// --- Capture ----------------------------------------------------------------

/** Captures at 48 kHz; whisper resamples anyway. */
const CAPTURE_RATE = 48000;

/** A getUserMedia failure's name (`NotAllowedError`, `NotFoundError`, `NotReadableError`, ...). */
const mediaErrorName = (e: unknown) => (e instanceof DOMException || e instanceof Error ? e.name : String(e));

class Recorder {
  private stream: MediaStream | null = null;
  private context: AudioContext | null = null;
  private chunks: Float32Array[] = [];
  private rate = CAPTURE_RATE;
  readonly levels = new Set<(level: number) => void>();

  get recording(): boolean {
    return this.stream !== null;
  }

  /** True, or why not: permission refused, or the device would not open (the browser's error name). */
  async start(deviceId: string | null): Promise<true | { denied: boolean; why?: string }> {
    if (this.recording) return true;
    if (!(await bridge.micAccess())) return { denied: true };
    const open = (id: string | null) =>
      navigator.mediaDevices.getUserMedia({
        audio: { ...(id ? { deviceId: { exact: id } } : {}), channelCount: 1, sampleRate: CAPTURE_RATE, echoCancellation: false, noiseSuppression: false, autoGainControl: false },
      });
    let stream: MediaStream;
    try {
      stream = await open(deviceId);
    } catch (first) {
      // The chosen mic went between the list and the open: the system default, as with no choice at all.
      if (!deviceId || mediaErrorName(first) === "NotAllowedError") return { denied: mediaErrorName(first) === "NotAllowedError", why: mediaErrorName(first) };
      try {
        stream = await open(null);
      } catch (e) {
        return { denied: mediaErrorName(e) === "NotAllowedError", why: mediaErrorName(e) };
      }
    }
    let context: AudioContext;
    try {
      // PipeWire and PulseAudio both run at 48 kHz by default; another rate is resampled by Chromium.
      context = new AudioContext({ sampleRate: CAPTURE_RATE });
    } catch {
      // A rate the output refuses: the device's own, which the WAV header then carries.
      try {
        context = new AudioContext();
      } catch (e) {
        for (const track of stream.getTracks()) track.stop();
        return { denied: false, why: mediaErrorName(e) };
      }
    }
    if (context.state === "suspended") await context.resume().catch(() => undefined);
    this.rate = context.sampleRate;
    const source = context.createMediaStreamSource(stream);
    // ~85 ms a block at 48 kHz, the level stream's pace.
    const tap = context.createScriptProcessor(4096, 1, 1);
    tap.onaudioprocess = (e) => {
      const block = new Float32Array(e.inputBuffer.getChannelData(0));
      this.chunks.push(block);
      let sum = 0;
      for (const s of block) sum += s * s;
      const rms = Math.sqrt(sum / block.length);
      // dBFS: 0 is full scale, -60 or below is silence.
      const db = rms > 0 ? 20 * Math.log10(rms) : -60;
      const level = Math.min(1, Math.max(0, (db + 60) / 60));
      for (const listener of this.levels) listener(level);
    };
    source.connect(tap);
    tap.connect(context.destination);
    this.stream = stream;
    this.context = context;
    this.chunks = [];
    return true;
  }

  /** The take as a 16-bit mono WAV, or null when nothing usable was captured. */
  async stop(): Promise<Uint8Array | null> {
    if (!this.recording) return null;
    for (const listener of this.levels) listener(0);
    const chunks = this.chunks;
    await this.close();
    const wav = encodeWav(chunks, this.rate);
    // A header-only file is a failed take; never hand it to whisper.
    return wav.byteLength < 1024 ? null : wav;
  }

  async cancel(): Promise<void> {
    await this.close();
  }

  private async close(): Promise<void> {
    for (const track of this.stream?.getTracks() ?? []) track.stop();
    this.stream = null;
    this.chunks = [];
    const context = this.context;
    this.context = null;
    await context?.close().catch(() => undefined);
  }
}

function encodeWav(chunks: Float32Array[], rate: number): Uint8Array {
  const samples = chunks.reduce((n, c) => n + c.length, 0);
  const bytes = new Uint8Array(44 + samples * 2);
  const view = new DataView(bytes.buffer);
  const ascii = (at: number, text: string) => {
    for (let i = 0; i < text.length; i++) bytes[at + i] = text.charCodeAt(i);
  };
  ascii(0, "RIFF");
  view.setUint32(4, 36 + samples * 2, true);
  ascii(8, "WAVE");
  ascii(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, rate, true);
  view.setUint32(28, rate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  ascii(36, "data");
  view.setUint32(40, samples * 2, true);
  let at = 44;
  for (const chunk of chunks) {
    for (const s of chunk) {
      view.setInt16(at, Math.round(Math.max(-1, Math.min(1, s)) * 32767), true);
      at += 2;
    }
  }
  return bytes;
}

/** Whether [wav] holds only zero samples, as a cut-off mic delivers (a closed MacBook lid, a privacy switch). */
function isDigitalSilence(wav: Uint8Array): boolean {
  const view = new DataView(wav.buffer, wav.byteOffset, wav.byteLength);
  for (let at = 44; at + 1 < wav.byteLength; at += 2) if (view.getInt16(at, true) !== 0) return false;
  return true;
}

// --- The engine -------------------------------------------------------------

/** This machine's OS, as the main process names it; the user agent's until the machine is known. */
export function osPlatform(): string {
  const known = getState().machine?.platform;
  if (known) return known;
  const agent = navigator.userAgent;
  return agent.includes("Mac") ? "darwin" : agent.includes("Windows") ? "win32" : "linux";
}

export { runtimeMissingReason } from "./problems.ts";

/** Why dictation cannot run here, or null; whisper's model missing is a download, not a reason here. */
async function runtimeProblem(): Promise<{ problem: DictationProblem | null; packaged: boolean; engine: DictationEngine; probe: VoiceProbe }> {
  const probe = await probeVoice();
  const packaged = probe.whisper.packaged;
  const engine = effectiveEngine(dictationOptions(), probe);
  let problem: DictationProblem | null = null;
  if (engine === "off") problem = { message: l10n.voice.dictationOff, fix: "retry" };
  else if (engine === "apple" && !probe.apple.available) {
    const reason = probe.apple.helper ? (probe.apple.reason ?? l10n.voice.appleUnavailable) : packaged ? l10n.voice.appleHelperMissingInstalled : l10n.voice.appleHelperMissingCheckout;
    problem = { message: l10n.voice.appleUnavailableSwitch(reason), fix: "retry" };
  } else if (engine === "whisper" && !probe.whisper.runtime) problem = { message: runtimeMissingReason(osPlatform(), packaged), fix: "installRuntime" };
  return { packaged, problem, engine, probe };
}

/** A failure that carries the fix the mic's popover offers. */
class ProblemError extends Error {
  constructor(readonly problem: DictationProblem) {
    super(problem.message);
  }
}

class DictationController {
  state: DictationState = "idle";
  message: string | null = null;
  /** What fixes an `error` or `unavailable`, for the mic's popover. */
  fix: DictationFix | null = null;
  /** Whether this is a packaged app, as the last probe said: a missing runtime's steps differ. */
  packaged = true;
  downloadFraction = 0;
  /** What transcribes the take under way, fixed when it starts. */
  private engine: DictationEngine = "whisper";
  /** Why the engine is held for a long time, for blocked buttons to show. */
  ownerNote: string | null = null;
  owner: object | null = null;
  private generation = 0;
  private pending: Promise<unknown> | null = null;
  private cancelling: Promise<void> | null = null;
  private readonly recorder = new Recorder();
  private readonly listeners = new Set<() => void>();
  private version = 0;

  get busy(): boolean {
    return this.owner !== null;
  }

  get levels(): Set<(level: number) => void> {
    return this.recorder.levels;
  }

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  /** Changes on every notify, for `useSyncExternalStore`. */
  getVersion = () => this.version;

  private notify(): void {
    this.version++;
    for (const listener of this.listeners) listener();
  }

  private to(state: DictationState, problem: DictationProblem | null = null): void {
    this.state = state;
    this.message = problem?.message ?? null;
    this.fix = problem?.fix ?? null;
    this.notify();
  }

  private valid(generation: number): boolean {
    return generation === this.generation;
  }

  /** Brings the warm whisper server up ahead of the first transcription, when whisper.cpp is the engine. Best effort. */
  async warmUp(): Promise<boolean> {
    try {
      const probe = await probeVoice();
      if (effectiveEngine(dictationOptions(), probe) !== "whisper") return false;
      if (!probe.whisper.runtime || !probe.whisper.model) return false;
      return await bridge.whisperWarm(dictationOptions());
    } catch {
      return false;
    }
  }

  /** Re-probes the runtime; a no-op while a take runs. */
  async refreshAvailability(): Promise<void> {
    if (this.busy) return;
    const generation = this.generation;
    try {
      const { problem, packaged } = await runtimeProblem();
      if (!this.valid(generation) || this.busy) return;
      this.packaged = packaged;
      this.to(problem === null ? "idle" : "unavailable", problem);
    } catch (e) {
      if (this.valid(generation) && !this.busy) this.to("error", { message: l10n.voice.couldNotCheck(errorText(e)), fix: "retry" });
    }
  }

  /** Reserves the engine at once, so two fields pressed together cannot both win. Also the retry from an error. */
  start(owner: object): Promise<void> {
    if (this.busy) return Promise.resolve();
    this.owner = owner;
    const generation = ++this.generation;
    this.to("starting");
    const run = this.run(generation);
    this.pending = run;
    return run;
  }

  private async run(generation: number): Promise<void> {
    try {
      const { problem, packaged, engine, probe } = await runtimeProblem();
      if (!this.valid(generation)) return;
      this.packaged = packaged;
      if (problem !== null) {
        this.owner = null;
        this.to("unavailable", problem);
        return;
      }
      this.engine = engine;
      if (engine === "whisper" && !probe.whisper.model) {
        this.downloadFraction = 0;
        this.to("downloadingModel");
        const error = await downloadModel((fraction) => {
          if (!this.valid(generation)) return;
          this.downloadFraction = fraction;
          this.notify();
        });
        if (!this.valid(generation)) return;
        if (error) throw new ProblemError({ message: l10n.voice.couldNotDownloadModel(error), fix: "downloadModel" });
      }
      const options = dictationOptions();
      const device = attachedDevice(options, await listInputDevices());
      if (!this.valid(generation)) return;
      const opened = await this.recorder.start(device?.id ?? null);
      if (!this.valid(generation)) {
        await this.recorder.cancel();
        return;
      }
      if (opened !== true) throw new ProblemError(micProblem(osPlatform(), opened.denied, opened.why));
      this.to("recording");
    } catch (e) {
      await this.recorder.cancel();
      if (this.valid(generation)) {
        this.owner = null;
        this.to("error", e instanceof ProblemError ? e.problem : { message: l10n.voice.couldNotStart(errorText(e)), fix: "retry" });
      }
    }
  }

  /** Null when nothing was usable, the caller is not the owner, or the take was cancelled. */
  stopAndTranscribe(owner: object): Promise<string | null> {
    if (this.owner !== owner || this.state !== "recording" || this.cancelling) return Promise.resolve(null);
    const generation = this.generation;
    this.to("transcribing");
    const run = this.transcribe(generation);
    this.pending = run;
    return run;
  }

  private async transcribe(generation: number): Promise<string | null> {
    let result: string | null = null;
    let error: DictationProblem | null = null;
    try {
      const wav = await this.recorder.stop();
      if (!this.valid(generation)) return null;
      if (!wav) {
        error = { message: l10n.voice.noAudio, fix: "retry" };
        return null;
      }
      if (isDigitalSilence(wav)) {
        // The device itself sent nothing; the operator needs telling why.
        error = { message: osPlatform() === "darwin" ? l10n.voice.micSentNoSoundMac : l10n.voice.micSentNoSound, fix: "soundSettings" };
        return null;
      }
      const options = dictationOptions();
      const answer = this.engine === "apple" ? await bridge.appleSpeechTranscribe(wav) : await bridge.whisperTranscribe(wav, options);
      if ("error" in answer) throw new Error(answer.error);
      const text = stripSkipWords(answer.text.trim(), options.skipWords);
      if (this.valid(generation) && text) result = text;
    } catch (e) {
      error = { message: l10n.voice.couldNotTranscribe(errorText(e)), fix: "retry" };
    } finally {
      if (this.valid(generation)) {
        this.owner = null;
        this.to(error === null ? "idle" : "error", error);
      }
    }
    return this.valid(generation) ? result : null;
  }

  /** Only the owner can cancel. The hold lasts until in-flight work settles, so a mic that opens after the cancel is closed. */
  cancel(owner: object): Promise<void> {
    if (this.owner !== owner) return Promise.resolve();
    if (this.cancelling) return this.cancelling;
    ++this.generation;
    bridge.voiceCancelDownload(MODEL_KEY);
    const pending = this.pending;
    this.cancelling = (async () => {
      try {
        await pending?.catch(() => undefined);
        await this.recorder.cancel();
      } finally {
        this.owner = null;
        this.pending = null;
        this.cancelling = null;
        this.to("idle");
      }
    })();
    return this.cancelling;
  }
}

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** The speech model, with progress as a fraction; the error's words, or null. */
export function downloadModel(progress: (fraction: number) => void): Promise<string | null> {
  const off = bridge.onEvent((event) => {
    if (event.type === "voiceDownload" && event.key === MODEL_KEY && event.total) progress(event.received / event.total);
  });
  return bridge.voiceDownload(MODEL_KEY, { kind: "whisper" }).finally(off);
}

/** The app's one engine. */
export const dictation = new DictationController();

/** A field's handle on the engine (`DictationSession`). */
export class DictationSession {
  private released = false;
  private delivering = false;
  private generation = 0;
  private readonly listeners = new Set<() => void>();
  private version = 0;
  private off: () => void;

  constructor() {
    this.off = dictation.subscribe(() => this.changed());
  }

  /**
   * Takes a released session back, for a component mounted again with the
   * same one: React's StrictMode runs every effect's cleanup once in a dev
   * build, and a release that stuck left the mic doing nothing there.
   */
  attach(): void {
    if (!this.released) return;
    this.released = false;
    this.off = dictation.subscribe(() => this.changed());
    this.changed();
  }

  private changed(): void {
    if (this.released) return;
    this.version++;
    for (const listener of this.listeners) listener();
  }

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getVersion = () => this.version;

  /** True until the transcript reaches `finish`'s callback; the engine goes idle before delivery. */
  get busy(): boolean {
    return !this.released && (this.delivering || (dictation.owner === this && dictation.busy));
  }

  get foreignOwner(): boolean {
    return dictation.owner !== null && dictation.owner !== this;
  }

  get foreignOwnerReason(): string | null {
    return this.foreignOwner ? dictation.ownerNote : null;
  }

  start(): Promise<void> {
    return this.released ? Promise.resolve() : dictation.start(this);
  }

  /** A cancel or release before the text arrives drops it. */
  async finish(onTranscript: (text: string) => void): Promise<void> {
    if (this.released || this.foreignOwner || this.delivering) return;
    const generation = this.generation;
    this.delivering = true;
    this.changed();
    try {
      const text = await dictation.stopAndTranscribe(this);
      if (!this.released && generation === this.generation && text !== null) onTranscript(text);
    } finally {
      this.delivering = false;
      this.changed();
    }
  }

  cancel(): Promise<void> {
    this.generation++;
    return dictation.cancel(this);
  }

  release(): void {
    if (this.released) return;
    this.released = true;
    this.generation++;
    this.off();
    void dictation.cancel(this);
  }
}

/** A session for the life of the calling component; `DictationButton` follows its changes. */
export function useDictationSession(): DictationSession {
  const session = useMemo(() => new DictationSession(), []);
  useEffect(() => {
    session.attach();
    return () => session.release();
  }, [session]);
  return session;
}

/** Whether [session] holds a take, re-rendering the caller as that changes. */
export function useDictationBusy(session: DictationSession): boolean {
  return useSyncExternalStore(session.subscribe, () => session.busy);
}

/**
 * The transcript at the caret (over a selection), with a
 * space either side where the neighbouring text needs one. Inside a word, or
 * against an opening bracket or closing punctuation, no space is added.
 */
export function insertDictated(value: string, start: number, end: number, transcript: string): { text: string; caret: number } {
  const text = transcript.trim();
  if (!text) return { text: value, caret: end };
  const valid = start >= 0 && end >= start && end <= value.length;
  const from = valid ? start : value.length;
  const to = valid ? end : value.length;
  const before = value.slice(0, from);
  const after = value.slice(to);
  const word = /[\p{L}\p{N}_]/u;
  const left = [...before].at(-1) ?? "";
  const right = [...after][0] ?? "";
  const midWord = from === to && word.test(left) && word.test(right);
  const leading = !midWord && left !== "" && !/\s|[({[]/.test(left) && !/^[,.:;!?)}\]]/.test(text);
  const trailing = !midWord && right !== "" && !/\s|[,.:;!?)}\]]/.test(right);
  const inserted = `${leading ? " " : ""}${text}${trailing ? " " : ""}`;
  return { text: before + inserted + after, caret: from + inserted.length };
}

// --- Microphone test ---------------------------------------------------------

/**
 * Opens [deviceId] (null: the system default) and reports its level, 0 to 1,
 * about twenty times a second, for Settings' test. Nothing is recorded or kept.
 */
export async function testMicrophone(deviceId: string | null, onLevel: (level: number) => void): Promise<{ stop: () => void } | DictationProblem> {
  if (!(await bridge.micAccess())) return micProblem(osPlatform(), true);
  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: { ...(deviceId ? { deviceId: { exact: deviceId } } : {}), echoCancellation: false, noiseSuppression: false, autoGainControl: false } });
  } catch (e) {
    return micProblem(osPlatform(), mediaErrorName(e) === "NotAllowedError", mediaErrorName(e));
  }
  const context = new AudioContext();
  const analyser = context.createAnalyser();
  analyser.fftSize = 2048;
  context.createMediaStreamSource(stream).connect(analyser);
  const samples = new Float32Array(analyser.fftSize);
  const timer = window.setInterval(() => {
    analyser.getFloatTimeDomainData(samples);
    let sum = 0;
    for (const s of samples) sum += s * s;
    const rms = Math.sqrt(sum / samples.length);
    const db = rms > 0 ? 20 * Math.log10(rms) : -60;
    onLevel(Math.min(1, Math.max(0, (db + 60) / 60)));
  }, 50);
  return {
    stop: () => {
      window.clearInterval(timer);
      for (const track of stream.getTracks()) track.stop();
      void context.close().catch(() => undefined);
      onLevel(0);
    },
  };
}

/** Settings' test of the chosen mic: idle (null level), live with its level, or why it would not open. */
export function useMicrophoneTest(options: DictationOptions): { level: number | null; problem: DictationProblem | null; start: () => void; stop: () => void } {
  const [level, setLevel] = useState<number | null>(null);
  const [problem, setProblem] = useState<DictationProblem | null>(null);
  const [handle, setHandle] = useState<{ stop: () => void } | null>(null);
  useEffect(() => () => handle?.stop(), [handle]);
  // A new mic picked mid-test ends it; the next press opens the new one.
  useEffect(() => setHandle(null), [options.inputDeviceId]);
  useEffect(() => {
    if (!handle) setLevel(null);
  }, [handle]);
  return {
    level,
    problem,
    start: () => {
      setProblem(null);
      void (async () => {
        const device = attachedDevice(options, await listInputDevices());
        return testMicrophone(device?.id ?? null, setLevel);
      })().then((opened) => {
        if ("stop" in opened) {
          setLevel(0);
          setHandle(opened);
        } else setProblem(opened);
      });
    },
    stop: () => setHandle(null),
  };
}

// --- The dictate shortcut ----------------------------------------------------

/** A mic on screen: where it sits, and its press. */
type MicHandle = { node: () => HTMLElement | null; session: DictationSession; press: () => void };

const mics = new Set<MicHandle>();

/** Puts a mic in the shortcut's reach; the returned function takes it out. */
export function registerDictationMic(mic: MicHandle): () => void {
  mics.add(mic);
  return () => void mics.delete(mic);
}

const depth = (node: Node) => {
  let n = 0;
  for (let at: Node | null = node; at; at = at.parentNode) n++;
  return n;
};

/** How close [mic] sits to [field]: their nearest shared ancestor's depth, or -1 past a few levels up. */
function closeness(mic: HTMLElement, field: Element): number {
  let at: HTMLElement | null = mic;
  for (let hops = 0; at && hops < 8; hops++, at = at.parentElement) if (at.contains(field)) return depth(at);
  return -1;
}

/**
 * The shortcut presses the mic of the take under way, else the mic beside the
 * focused field (the one sharing the nearest ancestor with it).
 */
/** Presses the mic the shortcut means; false when no mic is near. */
function pressDictate(event: Event): boolean {
  const live = [...mics].find((mic) => dictation.owner === mic.session);
  let target = live;
  // The focused field, else (for a mouse button) the field under the pointer.
  const focused = document.activeElement && document.activeElement !== document.body ? document.activeElement : event instanceof MouseEvent && event.target instanceof Element ? event.target : null;
  if (!target && focused) {
    let best = -1;
    for (const mic of mics) {
      const node = mic.node();
      const score = node ? closeness(node, focused) : -1;
      if (score > best) [best, target] = [score, mic];
    }
  }
  if (!target) return false;
  event.preventDefault();
  event.stopPropagation();
  target.press();
  return true;
}

/** A bound mouse button's release, swallowed so it neither pastes (Linux) nor goes back a page. */
let swallowRelease = false;

window.addEventListener("keydown", (event) => triggered("dictate", event) && pressDictate(event), true);
window.addEventListener(
  "mousedown",
  (event) => {
    if (triggeredByMouse("dictate", event)) swallowRelease = pressDictate(event);
  },
  true,
);
for (const type of ["mouseup", "auxclick"] as const) {
  window.addEventListener(
    type,
    (event) => {
      if (!swallowRelease || !triggeredByMouse("dictate", event)) return;
      event.preventDefault();
      event.stopPropagation();
      if (type === "auxclick") swallowRelease = false;
    },
    true,
  );
}

// Loads whisper's model shortly after launch, so the first dictation answers at once; a no-op with no model.
setTimeout(() => void dictation.warmUp(), 3000);
