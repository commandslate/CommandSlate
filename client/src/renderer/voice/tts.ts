// The board's one speaker: the chat's Listen button reads a
// reply sentence by sentence in a Kokoro or Piper voice (Settings > Voice >
// Speak with), the main process synthesising the next sentence while this
// window plays the last. There is no operating system voice: with no engine
// voice installed, nothing is spoken (the first Listen downloads the default
// one). macOS has Kokoro only. One reading at a time: starting another stops the first.
import { useSyncExternalStore } from "react";

import type { ReadAloudEngine, VoiceProbe } from "../../shared/bridge.ts";
import { KOKORO_DEFAULT_VOICE, KOKORO_PREFIX, KOKORO_VOICES } from "../../shared/kokoroVoices.ts";
import { PIPER_DEFAULT_VOICE, PIPER_PREFIX, PIPER_VOICES } from "../../shared/piperVoices.ts";
import { diagnostics } from "../diagnostics/diagnostics.ts";
import { l10n } from "../l10n.ts";
import { settingOf } from "../lib/settings.ts";
import { getState, notify, subscribeStore } from "../store.ts";
import { osPlatform } from "./dictation.ts";

const bridge = window.commandslate;

/** `VoiceAvailability`: whether anything can speak here, once probed. [neural*] are the picked engine's. */
type VoiceAvailability = { probed: boolean; engine: ReadAloudEngine; neuralReady: boolean; neuralFailed: boolean };

type TtsVoice = { id: string; label: string };

type Snapshot = {
  availability: VoiceAvailability;
  /** The key passed to `readOut` while it reads, or null. */
  readingOut: string | null;
  /** What the voice select offers: the picked engine's installed voices. */
  voices: TtsVoice[];
  probe: VoiceProbe | null;
};

/** Each engine's catalog, settings prefix, default voice and the setting that keeps its pick. */
export const ENGINES = {
  kokoro: { voices: KOKORO_VOICES, prefix: KOKORO_PREFIX, fallback: KOKORO_DEFAULT_VOICE, setting: "voiceId", label: "Kokoro" },
  piper: { voices: PIPER_VOICES, prefix: PIPER_PREFIX, fallback: PIPER_DEFAULT_VOICE, setting: "piperVoiceId", label: "Piper" },
} as const;

let snapshot: Snapshot = {
  availability: { probed: false, engine: "kokoro", neuralReady: false, neuralFailed: false },
  readingOut: null,
  voices: [],
  probe: null,
};
const listeners = new Set<() => void>();
const publish = (change: Partial<Snapshot>) => {
  snapshot = { ...snapshot, ...change };
  for (const listener of listeners) listener();
};
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

export function useVoice<T>(pick: (s: Snapshot) => T): T {
  return useSyncExternalStore(subscribe, () => pick(snapshot));
}

/** Whether the probe ran and found nothing that can speak. */
export const voiceUnavailable = (a: VoiceAvailability) => a.probed && !a.neuralReady;

export function unavailableDetail(a: VoiceAvailability): string {
  if (a.engine === "piper") return a.neuralFailed ? l10n.voice.unavailablePiperFailed : l10n.voice.unavailablePiperMissing;
  return a.neuralFailed ? l10n.voice.unavailableKokoroFailed : l10n.voice.unavailableKokoroMissing;
}

/** Speech starts on the first while the rest queue. */
function toSentences(text: string): string[] {
  const collapsed = text.replace(/\s+/g, " ").trim();
  if (!collapsed) return [];
  const sentences = [...collapsed.matchAll(/[^.!?]+(?:[.!?]+|$)/g)].map((m) => m[0].trim()).filter(Boolean);
  return sentences.length ? sentences : [collapsed];
}

/** Markdown read as prose: no fences, marks or link targets spoken. */
export function spoken(markdown: string): string {
  return markdown
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/`([^`]*)`/g, "$1")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/[*_#>~|]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

// --- Neural playback --------------------------------------------------------

let audio: AudioContext | null = null;
let playing: AudioBufferSourceNode | null = null;

/** Plays s16le mono PCM at [rate] to its end, or until `stop`. */
async function play(pcm: Uint8Array, rate: number): Promise<void> {
  const samples = Math.floor(pcm.byteLength / 2);
  if (samples === 0) return;
  audio ??= new AudioContext();
  if (audio.state === "suspended") await audio.resume();
  const buffer = audio.createBuffer(1, samples, rate);
  const channel = buffer.getChannelData(0);
  const view = new DataView(pcm.buffer, pcm.byteOffset, samples * 2);
  for (let i = 0; i < samples; i++) channel[i] = view.getInt16(i * 2, true) / 32768;
  const source = audio.createBufferSource();
  source.buffer = buffer;
  source.connect(audio.destination);
  playing = source;
  await new Promise<void>((resolve) => {
    source.onended = () => resolve();
    source.start();
  });
  if (playing === source) playing = null;
}

// --- The service ------------------------------------------------------------

/** Bumped by every stop, so a reading in flight gives up between sentences. */
let generation = 0;

const rateSetting = () => Math.min(1, Math.max(0, settingOf(getState().settings, "voiceRate")));
/** Whether Piper is offered: not on macOS, where read-aloud is Kokoro or nothing. */
export const piperOffered = (): boolean => osPlatform() !== "darwin";
/** Anything but "piper" is Kokoro, so a hand-edited value cannot leave read-aloud without an engine. */
export const engineSetting = (): ReadAloudEngine => (piperOffered() && settingOf(getState().settings, "voiceEngine") === "piper" ? "piper" : "kokoro");
/** The picked engine's stored voice. */
const voiceSetting = (engine: ReadAloudEngine = engineSetting()) => settingOf(getState().settings, ENGINES[engine].setting);
/** The setting a pick from the voice select is kept in. */
export const settingForVoice = (id: string) => (id.startsWith(PIPER_PREFIX) ? "piperVoiceId" : "voiceId");

/** Republishes what can speak and the voices to pick from, for the picked engine and the last probe. */
function republish(probe: VoiceProbe | null): void {
  const engine = engineSetting();
  const found = probe?.[engine];
  const neuralReady = found?.ready ?? false;
  const { voices: catalog, prefix, label } = ENGINES[engine];
  const voices: TtsVoice[] = neuralReady
    ? catalog.filter((v) => found!.onDisk.includes(v.id)).map((v) => ({ id: `${prefix}${v.id}`, label: `${label}: ${v.label}` }))
    : [];
  publish({ probe, voices, availability: { probed: true, engine, neuralReady, neuralFailed: found?.failed ?? false } });
}

/** Probes the engines and republishes what can speak and the voices to pick from. Never throws. */
export async function upgradeBackend(): Promise<void> {
  let probe: VoiceProbe | null = null;
  try {
    probe = await bridge.voiceProbe();
  } catch (e) {
    bridge.ttsLog(`voice probe failed (${String(e)}) - nothing can be read aloud until it works.`);
    diagnostics.recordThrottled("voice", "Could not list the installed voices", { error: String(e) });
  }
  republish(probe);
  const { availability } = snapshot;
  if (!availability.neuralReady) {
    bridge.ttsLog(`no ${availability.engine} voice ready - read-aloud is off until one is installed. Nothing will be spoken, and nothing will pretend to be.`);
  }
}

/** The voice the sidecar speaks in: the picked engine's choice when installed, else its default, else its first on disk. */
export function activeNeuralVoice(): { engine: ReadAloudEngine; id: string } | null {
  const { availability, probe } = snapshot;
  if (!availability.neuralReady || !probe) return null;
  const engine = availability.engine;
  const { prefix, fallback } = ENGINES[engine];
  const stored = voiceSetting(engine);
  const asked = stored.startsWith(prefix) ? stored.slice(prefix.length) : stored;
  const onDisk = probe[engine].onDisk;
  if (onDisk.includes(asked)) return { engine, id: asked };
  if (onDisk.includes(fallback)) return { engine, id: fallback };
  const first = [...onDisk].sort()[0];
  return first ? { engine, id: first } : null;
}

function stopAndClear(): void {
  generation++;
  if (snapshot.readingOut !== null) publish({ readingOut: null });
  bridge.voiceInterrupt();
  try {
    playing?.stop();
  } catch {
    // Already ended.
  }
  playing = null;
}

/** Reads [text] (markdown) aloud for the chat's Listen button, under [key]. */
async function readOut(key: string, text: string): Promise<void> {
  stopAndClear();
  const gen = generation;
  publish({ readingOut: key });
  const sentences = toSentences(spoken(text));
  const rate = rateSetting();
  const engine = snapshot.availability.engine;
  const voiceId = voiceSetting(engine);
  // The sidecar's speed: 0.5 + rate, so 1 is normal and 1.5 half again as fast.
  const speed = Math.min(1.6, Math.max(0.5, 0.5 + rate));
  try {
    if (snapshot.availability.neuralReady) {
      // One sentence ahead, so the next is ready when this one ends.
      let next = sentences.length ? bridge.voiceSynth(sentences[0]!, engine, voiceId, speed) : null;
      for (let i = 0; i < sentences.length && gen === generation; i++) {
        const result = await next!;
        next = i + 1 < sentences.length ? bridge.voiceSynth(sentences[i + 1]!, engine, voiceId, speed) : null;
        if (gen !== generation || result.state === "interrupted") break;
        if (result.state === "spoken") {
          await play(result.pcm, result.sampleRate);
          continue;
        }
        // The engine would not take it: marked down, and the reading ends.
        publish({ availability: { ...snapshot.availability, neuralReady: false, neuralFailed: true } });
        bridge.ttsLog(`utterance not spoken - ${engine} would not take it: "${sentences[i]!}"`);
        break;
      }
    }
  } finally {
    if (gen === generation && snapshot.readingOut === key) publish({ readingOut: null });
  }
}

export function stopReadOut(): void {
  if (snapshot.readingOut === null) return;
  stopAndClear();
}

/** Whether a download would help: the sidecar is here but the picked engine has no voice (or Kokoro no model). */
function needsProvisioning(): boolean {
  const probe = snapshot.probe;
  if (!probe) return false;
  if (snapshot.availability.engine === "piper") return probe.piper.sidecar && probe.piper.onDisk.length === 0;
  return probe.kokoro.sidecar && (!probe.kokoro.model || probe.kokoro.onDisk.length === 0);
}

let provisioning: Promise<void> | null = null;

/** Fetches the picked engine's default voice (and Kokoro's model) the first time read-aloud is used. Single-flight. */
function provisionNeuralVoice(): Promise<void> {
  provisioning ??= (async () => {
    const engine = snapshot.availability.engine;
    const { prefix, fallback } = ENGINES[engine];
    try {
      bridge.ttsLog(`${engine} first-run fetch: downloading the default voice (${fallback}) so read-aloud can speak.`);
      const error = await bridge.voiceDownload(`${prefix}${fallback}`, { kind: engine, voiceId: fallback });
      if (error) throw new Error(error);
      await upgradeBackend();
    } catch (e) {
      diagnostics.record("voice", `Could not download the ${ENGINES[engine].label} voice`, { error: String(e) });
      notify("error", [l10n.voice.couldNotSetUp]);
    } finally {
      provisioning = null;
    }
  })();
  return provisioning;
}

/** The Listen button: fetches the engine's default voice on first use and waits for it, as nothing else can speak. */
export async function readOutReply(key: string, text: string): Promise<void> {
  if (!snapshot.availability.probed) await upgradeBackend();
  if (needsProvisioning()) await provisionNeuralVoice();
  if (voiceUnavailable(snapshot.availability)) {
    notify("error", [l10n.voice.unavailableHeadline]);
    return;
  }
  await readOut(key, text);
}

/** Whether [key] is the message being read aloud. */
export function useReadingOut(key: string): boolean {
  return useVoice((s) => s.readingOut === key);
}

void upgradeBackend();

// CommandVoice's stop flag, and leaving a thread, end the reading.
bridge.onEvent((event) => {
  if (event.type === "stopSpeaking") stopAndClear();
});
let threadId = getState().threadId;
subscribeStore(() => {
  const now = getState().threadId;
  if (now === threadId) return;
  threadId = now;
  if (snapshot.readingOut !== null) stopAndClear();
});

// Switching engine stops the reading and offers the other engine's voices.
subscribeStore(() => {
  if (!snapshot.availability.probed || engineSetting() === snapshot.availability.engine) return;
  if (snapshot.readingOut !== null) stopAndClear();
  republish(snapshot.probe);
});
