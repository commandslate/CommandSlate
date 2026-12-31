// The voice call's setup, as the window and the main process both speak of
// it: what the operator chose, the language models on offer, and where an
// install or a start stands. Everything runs on this computer.

import { PIPER_VOICES } from "./piperVoices.ts";

/** A language model the call can run, as llama.cpp loads it. Both are Apache-2.0. */
export type VoiceCallModel = { id: string; fileName: string; url: string; bytes: number; sha256: string };

const qwen = (repo: string, revision: string, fileName: string) => `https://huggingface.co/Qwen/${repo}/resolve/${revision}/${fileName}?download=true`;

/** The first is the default: it answers soonest, and calls tools as asked. */
export const VOICE_CALL_MODELS: VoiceCallModel[] = [
  {
    id: "qwen3-4b",
    fileName: "Qwen3-4B-Q4_K_M.gguf",
    url: qwen("Qwen3-4B-GGUF", "bc640142c66e1fdd12af0bd68f40445458f3869b", "Qwen3-4B-Q4_K_M.gguf"),
    bytes: 2497280256,
    sha256: "7485fe6f11af29433bc51cab58009521f205840f5b4ae3a32fa7f92e8534fdf5",
  },
  {
    id: "qwen3-8b",
    fileName: "Qwen3-8B-Q4_K_M.gguf",
    url: qwen("Qwen3-8B-GGUF", "7c41481f57cb95916b40956ab2f0b139b296d974", "Qwen3-8B-Q4_K_M.gguf"),
    bytes: 5027783488,
    sha256: "d98cdcbd03e17ce47681435b5150e34c1417f50b5c0019dd560e4882c5745785",
  },
];

export const voiceCallModel = (id: string): VoiceCallModel => VOICE_CALL_MODELS.find((m) => m.id === id) ?? VOICE_CALL_MODELS[0]!;

/** Claude models a call can answer with, on the operator's own API key. The first is the default: it answers soonest. */
export const VOICE_CALL_CLAUDE_MODELS = ["claude-haiku-5-5", "claude-sonnet-5-6"] as const;

/** Piper voices whose recordings carry their room's echo, which a call makes plain. */
const ECHOEY = new Set(["en_US-reza_ibrahim-medium", "en_US-mike-medium", "en_US-kathleen-low"]);

/** The Piper voices a call offers: a high-quality one starts speaking too late for a call. */
export const VOICE_CALL_PIPER_VOICES = PIPER_VOICES.filter((voice) => /-(low|medium)$/.test(voice.id) && !ECHOEY.has(voice.id));

/**
 * The whisper.cpp model a call hears with, kept beside the language model:
 * dictation's smaller one garbles names and coding words over a noisy line,
 * and this one answers in about 0.3 s a turn. MIT.
 */
export const VOICE_CALL_WHISPER: VoiceCallModel = {
  id: "whisper-small-en",
  fileName: "ggml-small.en-q5_1.bin",
  url: "https://huggingface.co/ggerganov/whisper.cpp/resolve/5359861c739e955e79d9a303bcbc70fb988958b1/ggml-small.en-q5_1.bin?download=true",
  bytes: 190098681,
  sha256: "bfdff4894dcb76bbf647d56263ea2a96645423f1669176f4844a1bf8e478ad30",
};

export const VOICE_CALL_DEFAULT_PORT = 7880;

/** What the operator chose. Off until they turn it on; nothing is fetched or run before that. */
export type VoiceCallSettings = {
  enabled: boolean;
  /** What thinks of the replies: the model on this computer, or Claude on the operator's API key. */
  answer: "local" | "claude";
  /** A `VOICE_CALL_MODELS` id. */
  model: string;
  /** A `VOICE_CALL_CLAUDE_MODELS` id. */
  claudeModel: string;
  /** What turns the operator's speech into words: a model on this computer, or ElevenLabs on the operator's API key. */
  hear: "local" | "elevenlabs";
  /** What speaks the replies: a voice on this computer, or ElevenLabs on the operator's API key. */
  speak: "local" | "elevenlabs";
  /** A Kokoro or Piper voice id; blank is the default voice. */
  voice: string;
  /** An ElevenLabs voice id; blank is ElevenLabs' default voice. */
  elevenVoice: string;
  /** How the ElevenLabs voice delivers: as the voice is set, held even, or with feeling. */
  elevenDelivery: "natural" | "steady" | "expressive";
  /** The LiveKit server's port; the two after it carry the audio. */
  port: number;
};

export const VOICE_CALL_DEFAULTS: VoiceCallSettings = { enabled: false, answer: "local", model: VOICE_CALL_MODELS[0]!.id, claudeModel: VOICE_CALL_CLAUDE_MODELS[0], hear: "local", speak: "local", voice: "", elevenVoice: "", elevenDelivery: "expressive", port: VOICE_CALL_DEFAULT_PORT };

/** A voice on the operator's ElevenLabs account. */
export type ElevenVoice = { id: string; name: string };
/** Why ElevenLabs would not list the account's voices: a key it does not know, one not allowed to read voices, or no answer. */
export type ElevenRefusal = "key" | "permission" | "unreachable";

/** Whose key a window hands over. */
export type VoiceCallKeyService = "claude" | "elevenlabs";

/** The parts an install fetches, in order. */
export type VoiceCallStep = "server" | "runtime" | "agent" | "model" | "speech";

export type VoiceCallStatus = {
  settings: VoiceCallSettings;
  /** False where no build of the server or the model runtime exists for this computer. */
  supported: boolean;
  /**
   * `off`; `installing` a [step]; `ready` (installed, nothing running);
   * `starting` and `running` around a call; `failed`, with [error], until
   * a retry or a change.
   */
  state: "off" | "installing" | "ready" | "starting" | "running" | "failed";
  step?: VoiceCallStep;
  received?: number;
  total?: number;
  error?: string;
  /** Whether a Claude API key is saved. The key itself never reaches a window. */
  keySet: boolean;
  /**
   * The sign-in that stands in for a key: `unavailable` without Anthropic's
   * `ant` CLI on this computer, else `signedOut`, `signingIn` or `signedIn`.
   */
  signIn: "unavailable" | "signedOut" | "signingIn" | "signedIn";
  /** Whether an ElevenLabs API key is saved. It never reaches a window either. */
  speakKeySet: boolean;
  /** The voices on that key's account; empty until ElevenLabs has answered. */
  elevenVoices: ElevenVoice[];
  /** Set while the last ask for the voices was refused. */
  elevenRefusal?: ElevenRefusal;
  /** Bytes the install keeps on disk, speech models shared with dictation and read-aloud aside. */
  diskBytes: number;
};

/** What every caller but the workspace window is told. */
export const VOICE_CALL_UNAVAILABLE: VoiceCallStatus = { settings: VOICE_CALL_DEFAULTS, supported: false, state: "off", keySet: false, signIn: "unavailable", speakKeySet: false, elevenVoices: [], diskBytes: 0 };
