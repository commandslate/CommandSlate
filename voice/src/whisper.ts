// Speech to text on this computer: one utterance, cut by the session's VAD, is
// posted as a WAV to whisper.cpp's server. The form is OpenAI's transcription
// form, so any server that takes that works at another URL.
import { type AudioBuffer, mergeFrames, normalizeLanguage, stt } from "@livekit/agents";
import type { AudioFrame } from "@livekit/rtc-node";

import type { Config } from "./config.ts";

type LocalStt = Extract<Config["stt"], { kind: "local" }>;

function wav(frame: AudioFrame): Buffer {
  const pcm = Buffer.from(frame.data.buffer, frame.data.byteOffset, frame.data.byteLength);
  const header = Buffer.alloc(44);
  header.write("RIFF", 0);
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write("WAVEfmt ", 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(frame.channels, 22);
  header.writeUInt32LE(frame.sampleRate, 24);
  header.writeUInt32LE(frame.sampleRate * frame.channels * 2, 28);
  header.writeUInt16LE(frame.channels * 2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36);
  header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]);
}

/** Whisper's marks for audio with no words in it ("[BLANK_AUDIO]", "(music)") are not speech. */
export const spoken = (raw: string) =>
  raw
    .replace(/[[(][^\])]*[\])]/g, " ")
    .replace(/\s+/g, " ")
    .trim();

export class WhisperSTT extends stt.STT {
  label = "commandslate.WhisperSTT";
  readonly #opts: LocalStt;
  readonly #hint: string;

  /** [hint] is text the model reads as what came before, which leans it towards those spellings. */
  constructor(opts: LocalStt, hint = "") {
    super({ streaming: false, interimResults: false });
    this.#opts = opts;
    this.#hint = hint;
  }

  override get model(): string {
    return this.#opts.model;
  }

  override get provider(): string {
    return new URL(this.#opts.url).host;
  }

  protected async _recognize(buffer: AudioBuffer, abortSignal?: AbortSignal): Promise<stt.SpeechEvent> {
    const form = new FormData();
    form.append("file", new Blob([new Uint8Array(wav(mergeFrames(buffer)))], { type: "audio/wav" }), "audio.wav");
    form.append("model", this.#opts.model);
    form.append("response_format", "json");
    form.append("temperature", "0");
    if (this.#hint) form.append("prompt", this.#hint);
    const response = await fetch(this.#opts.url, { method: "POST", body: form, signal: abortSignal, headers: this.#opts.apiKey ? { authorization: `Bearer ${this.#opts.apiKey}` } : undefined });
    if (!response.ok) throw new Error(`speech to text answered ${response.status} at ${this.#opts.url}`);
    const body = (await response.json()) as { text?: unknown };
    const text = typeof body.text === "string" ? spoken(body.text) : "";
    return { type: stt.SpeechEventType.FINAL_TRANSCRIPT, alternatives: [{ text, language: normalizeLanguage("en"), startTime: 0, endTime: 0, confidence: 0 }] };
  }

  // The session wraps this in its VAD, which cuts the utterances.
  stream(): stt.SpeechStream {
    throw new Error("WhisperSTT transcribes whole utterances");
  }
}
