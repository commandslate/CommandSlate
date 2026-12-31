// What the worker runs on, read from the environment `dev.mjs` hands it.
// Each model is one variable away from another: nothing here names a host
// that is not this computer unless the operator sets it.
import { readFileSync } from "node:fs";

const env = (name: string, fallback = "") => process.env[name]?.trim() || fallback;

const need = (name: string) => {
  const value = env(name);
  if (!value) throw new Error(`${name} is not set. Start the worker with \`node dev.mjs\`, which finds it.`);
  return value;
};

export type SidecarTts = {
  kind: "sidecar";
  /** The `kokoro-synth` binary, which speaks Piper voices too. */
  exe: string;
  engine: "piper" | "kokoro";
  /** Piper: the voice's `.onnx`. Kokoro: `model.onnx`. */
  model: string;
  /** Kokoro only: the voice's `.bin`. */
  voice: string;
  speed: number;
  sampleRate: number;
};

/** ElevenLabs on the operator's key; a blank voice is ElevenLabs' default. */
export type ElevenTts = { kind: "elevenlabs"; apiKey: string; voice: string; url: string; delivery: string };

export type HttpTts = { kind: "http"; url: string; model: string; voice: string; apiKey: string; sampleRate: number };

/** A Piper voice says its rate in the config beside it; Kokoro's is fixed. */
function sidecarRate(engine: "piper" | "kokoro", model: string): number {
  if (engine === "kokoro") return 24000;
  const config = JSON.parse(readFileSync(`${model}.json`, "utf8")) as { audio?: { sample_rate?: number } };
  return config.audio?.sample_rate ?? 22050;
}

function tts(): SidecarTts | HttpTts | ElevenTts {
  if (env("VOICE_TTS_PROVIDER") === "elevenlabs") return { kind: "elevenlabs", apiKey: need("VOICE_TTS_KEY"), voice: env("VOICE_TTS_VOICE"), url: env("VOICE_ELEVEN_URL"), delivery: env("VOICE_TTS_DELIVERY", "natural") };
  // An OpenAI-compatible speech server, when one is named, replaces the sidecar.
  const url = env("VOICE_TTS_URL");
  if (url) {
    return { kind: "http", url, model: env("VOICE_TTS_MODEL", "kokoro"), voice: env("VOICE_TTS_VOICE", "af_heart"), apiKey: env("VOICE_TTS_KEY", "local"), sampleRate: Number(env("VOICE_TTS_RATE", "24000")) };
  }
  const engine = env("VOICE_TTS_ENGINE", "piper") === "kokoro" ? "kokoro" : "piper";
  const model = need("VOICE_TTS_MODEL");
  return { kind: "sidecar", exe: need("VOICE_TTS_BIN"), engine, model, voice: engine === "kokoro" ? need("VOICE_TTS_VOICE") : "", speed: Number(env("VOICE_TTS_SPEED", "1")), sampleRate: sidecarRate(engine, model) };
}

export const config = () => ({
  llm:
    env("VOICE_LLM_PROVIDER", "local") === "claude"
      ? ({ kind: "claude", model: need("VOICE_LLM_MODEL"), apiKey: env("VOICE_LLM_KEY", ""), ant: env("VOICE_LLM_ANT", "") } as const)
      : ({ kind: "local", url: env("VOICE_LLM_URL", "http://127.0.0.1:11434/v1"), model: env("VOICE_LLM_MODEL", "qwen2.5:3b"), apiKey: env("VOICE_LLM_KEY", "local") } as const),
  /** whisper.cpp's server, or any server that takes OpenAI's transcription form; or ElevenLabs on the operator's key. */
  stt:
    env("VOICE_STT_PROVIDER", "local") === "elevenlabs"
      ? ({ kind: "elevenlabs", apiKey: need("VOICE_STT_KEY"), url: env("VOICE_ELEVEN_URL") } as const)
      : ({ kind: "local", url: env("VOICE_STT_URL", "http://127.0.0.1:7890/inference"), model: env("VOICE_STT_MODEL", "base.en"), apiKey: env("VOICE_STT_KEY") } as const),
  tts: tts(),
  /** Silence, in milliseconds, before a turn can end. */
  endpointingMs: Number(env("VOICE_ENDPOINTING_MS", "300")),
});

export type Config = ReturnType<typeof config>;
