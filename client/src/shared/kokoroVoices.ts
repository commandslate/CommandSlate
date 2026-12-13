/**
 * The Kokoro voice registry. Every voice is
 * a style vector for the same Apache-2.0 model, so all share its licence.
 * Piper's are in `piperVoices.ts`.
 */
import { piperVoice } from "./piperVoices.ts";

export interface VoiceLicence {
  name: string;
  /** The credit the licence asks for wherever the voice is used. */
  attribution?: string;
}

export const KOKORO_MODEL_LICENCE: VoiceLicence = {
  name: "Apache-2.0",
  attribution:
    "Kokoro-82M by hexgrad (Apache-2.0). Training data includes the Koniwa corpus (CC BY 3.0) and the SIWIS corpus (CC BY 4.0).",
};

export interface KokoroVoice {
  id: string;
  label: string;
  /** Exact size of `<id>.bin`; a download of any other size is refused. */
  bytes: number;
}

/** The English voices offered: the model card's A/B voices and best C+ ones. */
export const KOKORO_VOICES: KokoroVoice[] = [
  { id: "af_heart", label: "US English · Heart · female", bytes: 522240 },
  { id: "af_bella", label: "US English · Bella · female", bytes: 522240 },
  { id: "af_nicole", label: "US English · Nicole · female (whispered)", bytes: 522240 },
  { id: "af_aoede", label: "US English · Aoede · female", bytes: 522240 },
  { id: "af_kore", label: "US English · Kore · female", bytes: 522240 },
  { id: "af_sarah", label: "US English · Sarah · female", bytes: 522240 },
  { id: "am_michael", label: "US English · Michael · male", bytes: 522240 },
  { id: "am_fenrir", label: "US English · Fenrir · male", bytes: 522240 },
  { id: "am_puck", label: "US English · Puck · male", bytes: 522240 },
  { id: "bf_emma", label: "British English · Emma · female", bytes: 522240 },
  { id: "bf_isabella", label: "British English · Isabella · female", bytes: 522240 },
  { id: "bm_george", label: "British English · George · male", bytes: 522240 },
  { id: "bm_fable", label: "British English · Fable · male", bytes: 522240 },
];

/** The default voice: the model card's only A-grade voice. */
export const KOKORO_DEFAULT_VOICE = "af_heart";

/** Kokoro ids carry this in settings so they never collide with an OS voice name. */
export const KOKORO_PREFIX = "kokoro:";

export const kokoroVoice = (id: string) => KOKORO_VOICES.find((voice) => voice.id === id);

/** Whether [id] is British English; the sidecar's G2P picks its en-GB dictionary. */
export const kokoroVoiceIsBritish = (id: string) => id.startsWith("b");

const HF = "https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX/resolve/main";

/** Where [id]'s `.bin` is fetched from. */
export const kokoroVoiceUrl = (id: string) => `${HF}/voices/${id}.bin?download=true`;

/** The shared fp32 model every voice runs on; int8 measured 3.5x slower on the target CPUs. */
export const KOKORO_MODEL = { fileName: "model.onnx", bytes: 325532232, url: `${HF}/onnx/model.onnx?download=true` };

/** The dictation model, under `<data>/whisper`; its exact size, so a truncated or HTML download fails. */
export const WHISPER_MODEL = {
  fileName: "ggml-base.en.bin",
  bytes: 147964211,
  url: "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-base.en.bin?download=true",
};

/** Kokoro's fixed output: s16le mono at 24 kHz. A Piper voice's rate is in its config. */
export const KOKORO_SAMPLE_RATE = 24000;

/** The licence of a Kokoro or Piper voice the registries list; an outside voice has none known. */
export const voiceLicence = (id: string) => (kokoroVoice(id) ? KOKORO_MODEL_LICENCE : piperVoice(id)?.licence);

/** `af_heart` reads `Kokoro: US English · Heart · female`, a Piper id `Piper: ...`; an unknown id reads as itself. */
export function voiceDisplayName(id: string) {
  const voice = kokoroVoice(id);
  if (voice) return `Kokoro: ${voice.label}`;
  const piper = piperVoice(id);
  return piper ? `Piper: ${piper.label}` : id;
}
