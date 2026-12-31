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

/**
 * Below this, words heard while the agent speaks are taken for its own voice
 * coming back through the microphone: the model writes a faint copy of
 * speech as words at about -0.5, and a voice at the microphone at -0.05 to
 * -0.25.
 */
const ECHO_CONFIDENCE = -0.4;

/**
 * What the model writes for a stretch with no words in it, when it does not
 * mark it blank: a breath or a room's hum comes back as one of these, at a
 * confidence of about -0.5, where the same word really said is above -0.25.
 */
const STRAY = new Set(["you", "thank you", "thanks", "thanks for watching", "bye", "okay", "so", "oh", "hmm", "uh", "um"]);
const STRAY_CONFIDENCE = -0.4;
/** Below this the model is guessing at noise, whatever it wrote. */
const NOISE_CONFIDENCE = -1;

const RECOGNISE_TIMEOUT_MS = 15_000;

const plain = (text: string) => text.toLowerCase().replace(/[^a-z0-9 ]/g, " ").replace(/\s+/g, " ").trim();

/** Whether [text] is a run of three or more words lifted from [hint], which nobody says in a call. */
export function hinted(text: string, hint: string): boolean {
  const said = plain(text);
  return said.split(" ").length >= 3 && plain(hint).includes(said);
}

type Segment = { text?: string; avg_logprob?: number };

/** The words of the segments worth keeping: not blank marks, not noise, not a stray word the model put on a quiet stretch. */
export function kept(segments: Segment[]): Segment[] {
  return segments.flatMap((segment) => {
    const text = spoken(segment.text ?? "");
    const sure = segment.avg_logprob ?? 0;
    const bare = text.toLowerCase().replace(/[^a-z ]/g, "").trim();
    return text === "" || sure < NOISE_CONFIDENCE || (sure < STRAY_CONFIDENCE && STRAY.has(bare)) ? [] : [{ text, avg_logprob: sure }];
  });
}

/** The mean of the segments' log probabilities; nothing to go on reads as sure. */
function confidence(segments: { avg_logprob?: number }[] | undefined): number {
  const each = (segments ?? []).map((s) => s.avg_logprob).filter((p): p is number => typeof p === "number");
  return each.length > 0 ? each.reduce((a, b) => a + b, 0) / each.length : 0;
}

export class WhisperSTT extends stt.STT {
  label = "commandslate.WhisperSTT";
  readonly #opts: LocalStt;
  readonly #hint: string;
  /**
   * Set by the call: whether audio that began [startedAt] was heard while the
   * agent itself was speaking. What is heard then may be the agent's own
   * voice coming back through the microphone.
   */
  overAgent: (startedAt: number) => boolean = () => false;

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
    // Before the model is asked: the time it takes is not part of when this was said.
    const heardAt = Date.now();
    // Utterances are recognised one after another, so one that hangs would deafen the rest of the call.
    const limit = AbortSignal.timeout(RECOGNISE_TIMEOUT_MS);
    const form = new FormData();
    form.append("file", new Blob([new Uint8Array(wav(mergeFrames(buffer)))], { type: "audio/wav" }), "audio.wav");
    form.append("model", this.#opts.model);
    form.append("response_format", "verbose_json");
    form.append("temperature", "0");
    if (this.#hint) form.append("prompt", this.#hint);
    const response = await fetch(this.#opts.url, { method: "POST", body: form, signal: abortSignal ? AbortSignal.any([abortSignal, limit]) : limit, headers: this.#opts.apiKey ? { authorization: `Bearer ${this.#opts.apiKey}` } : undefined });
    if (!response.ok) throw new Error(`speech to text answered ${response.status} at ${this.#opts.url}`);
    const body = (await response.json()) as { text?: unknown; segments?: Segment[] };
    // A server that gives no segments is taken at its word.
    const segments = Array.isArray(body.segments) && body.segments.length > 0 ? kept(body.segments) : undefined;
    const said = segments ? segments.map((s) => s.text).join(" ") : typeof body.text === "string" ? spoken(body.text) : "";
    // Given only noise, the model can write its hint back as if it were speech.
    const heard = hinted(said, this.#hint) ? "" : said;
    const sure = confidence(segments ?? body.segments);
    const frame = mergeFrames(buffer);
    const echo = heard !== "" && sure < ECHO_CONFIDENCE && this.overAgent(heardAt - (frame.samplesPerChannel / frame.sampleRate) * 1000);
    // Never the words: how sure the model was, for telling an echo from a quiet voice.
    if (echo) console.log(`[voice] dropped ${heard.split(" ").length} faint words heard over the agent's own voice (confidence ${sure.toFixed(2)})`);
    const text = echo ? "" : heard;
    return { type: stt.SpeechEventType.FINAL_TRANSCRIPT, alternatives: [{ text, language: normalizeLanguage("en"), startTime: 0, endTime: 0, confidence: 0 }] };
  }

  // The session wraps this in its VAD, which cuts the utterances.
  stream(): stt.SpeechStream {
    throw new Error("WhisperSTT transcribes whole utterances");
  }
}
