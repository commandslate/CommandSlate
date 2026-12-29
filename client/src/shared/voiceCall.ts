// The voice call's setup, as the window and the main process both speak of
// it: what the operator chose, the language models on offer, and where an
// install or a start stands. Everything runs on this computer.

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

export const VOICE_CALL_DEFAULT_PORT = 7880;

/** What the operator chose. Off until they turn it on; nothing is fetched or run before that. */
export type VoiceCallSettings = {
  enabled: boolean;
  /** A `VOICE_CALL_MODELS` id. */
  model: string;
  /** A Piper voice id; blank is the default voice. */
  voice: string;
  /** The LiveKit server's port; the two after it carry the audio. */
  port: number;
};

export const VOICE_CALL_DEFAULTS: VoiceCallSettings = { enabled: false, model: VOICE_CALL_MODELS[0]!.id, voice: "", port: VOICE_CALL_DEFAULT_PORT };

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
  /** Bytes the install keeps on disk, speech models shared with dictation and read-aloud aside. */
  diskBytes: number;
};

/** What every caller but the workspace window is told. */
export const VOICE_CALL_UNAVAILABLE: VoiceCallStatus = { settings: VOICE_CALL_DEFAULTS, supported: false, state: "off", diskBytes: 0 };
