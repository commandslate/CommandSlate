/**
 * The Piper voice registry. Each voice is its own model (`<id>.onnx` and its
 * `<id>.onnx.json`), so each carries its own dataset's licence. Only voices
 * cleared for commercial use are offered: the blocked ones (RyanSpeech,
 * Lessac, Hi-Fi-CAPTAIN, L2-ARCTIC, SEMAINE, alan) and those whose licence
 * does not resolve (amy, danny, kusal, arctic) are left out. The sidecar
 * phonemises with misaki, not espeak-ng, so nothing GPL comes with them.
 */
// Type-only, so the two registries do not import each other at run time.
import type { VoiceLicence } from "./kokoroVoices.ts";

export interface PiperVoice {
  id: string;
  label: string;
  /** Folder in rhasspy/piper-voices. */
  path: string;
  /** Exact sizes of `<id>.onnx` and `<id>.onnx.json`; a download of any other size is refused. */
  onnxBytes: number;
  jsonBytes: number;
  licence: VoiceLicence;
}

const publicDomainLibriVox: VoiceLicence = { name: "public domain (LibriVox)" };
const publicDomainLjSpeech: VoiceLicence = { name: "public domain (LJ Speech)" };
const cc0: VoiceLicence = { name: "CC0" };
const openSlr83: VoiceLicence = { name: "CC BY-SA 4.0", attribution: "UK and Ireland English Dialect corpus, OpenSLR 83" };

export const PIPER_VOICES: PiperVoice[] = [
  { id: "en_US-joe-medium", label: "US English · Joe · male", path: "en/en_US/joe/medium", onnxBytes: 63221984, jsonBytes: 6284, licence: cc0 },
  { id: "en_US-mike-medium", label: "US English · Mike · male", path: "en/en_US/mike/medium", onnxBytes: 63221984, jsonBytes: 6282, licence: cc0 },
  { id: "en_US-bryce-medium", label: "US English · Bryce · male", path: "en/en_US/bryce/medium", onnxBytes: 63531379, jsonBytes: 4966, licence: { name: "public domain" } },
  { id: "en_US-john-medium", label: "US English · John · male", path: "en/en_US/john/medium", onnxBytes: 63531379, jsonBytes: 4965, licence: publicDomainLibriVox },
  { id: "en_US-norman-medium", label: "US English · Norman · male", path: "en/en_US/norman/medium", onnxBytes: 63531379, jsonBytes: 4968, licence: publicDomainLibriVox },
  { id: "en_US-reza_ibrahim-medium", label: "US English · Reza Ibrahim · male", path: "en/en_US/reza_ibrahim/medium", onnxBytes: 63511038, jsonBytes: 4976, licence: cc0 },
  { id: "en_US-kristin-medium", label: "US English · Kristin · female", path: "en/en_US/kristin/medium", onnxBytes: 63531379, jsonBytes: 4968, licence: publicDomainLibriVox },
  { id: "en_US-ljspeech-medium", label: "US English · LJ · female", path: "en/en_US/ljspeech/medium", onnxBytes: 63531379, jsonBytes: 4972, licence: publicDomainLjSpeech },
  { id: "en_US-ljspeech-high", label: "US English · LJ · female (high quality)", path: "en/en_US/ljspeech/high", onnxBytes: 114199011, jsonBytes: 4970, licence: publicDomainLjSpeech },
  { id: "en_US-kathleen-low", label: "US English · Kathleen · female (low quality)", path: "en/en_US/kathleen/low", onnxBytes: 63104526, jsonBytes: 4169, licence: cc0 },
  {
    id: "en_US-sam-medium",
    label: "US English · Sam · non-binary",
    path: "en/en_US/sam/medium",
    onnxBytes: 63221984,
    jsonBytes: 6325,
    licence: { name: "Apache-2.0", attribution: "Sam, the Accenture non-binary voice - github.com/Sam-Accenture-Non-Binary-Voice/non-binary-voice-files" },
  },
  {
    id: "en_GB-alba-medium",
    label: "British English · Alba · female",
    path: "en/en_GB/alba/medium",
    onnxBytes: 63221984,
    jsonBytes: 6295,
    licence: { name: "CC BY 4.0", attribution: "Edinburgh DataShare corpus 10283/3270" },
  },
  { id: "en_GB-cori-medium", label: "British English · Cori · female", path: "en/en_GB/cori/medium", onnxBytes: 63221984, jsonBytes: 6354, licence: publicDomainLibriVox },
  { id: "en_GB-cori-high", label: "British English · Cori · female (high quality)", path: "en/en_GB/cori/high", onnxBytes: 114219352, jsonBytes: 4963, licence: publicDomainLibriVox },
  {
    id: "en_GB-jenny_dioco-medium",
    // The dataset's terms ask for the voice to be called "Jenny (Dioco)".
    label: "British English · Jenny (Dioco) · female",
    path: "en/en_GB/jenny_dioco/medium",
    onnxBytes: 63221984,
    jsonBytes: 6375,
    licence: { name: "Jenny TTS dataset licence", attribution: "Jenny (Dioco) - github.com/dioco-group/jenny-tts-dataset" },
  },
  { id: "en_GB-northern_english_male-medium", label: "British English · Northern English · male", path: "en/en_GB/northern_english_male/medium", onnxBytes: 63221984, jsonBytes: 6267, licence: openSlr83 },
  { id: "en_GB-southern_english_female-low", label: "British English · Southern English · female (low quality)", path: "en/en_GB/southern_english_female/low", onnxBytes: 63104526, jsonBytes: 4189, licence: openSlr83 },
];

/** A clear, medium-size CC0 voice. */
export const PIPER_DEFAULT_VOICE = "en_US-joe-medium";

/** Piper ids carry this in settings, like `kokoro:`. */
export const PIPER_PREFIX = "piper:";

export const piperVoice = (id: string) => PIPER_VOICES.find((voice) => voice.id === id);

/** A fixed revision, so an upstream re-export cannot change a file under its pinned size. */
const HF = "https://huggingface.co/rhasspy/piper-voices/resolve/9642c3d66c983be64ac78d7c95eaa30aee17f638";

export const piperVoiceUrls = (voice: PiperVoice) => ({
  onnx: `${HF}/${voice.path}/${voice.id}.onnx?download=true`,
  json: `${HF}/${voice.path}/${voice.id}.onnx.json?download=true`,
});
