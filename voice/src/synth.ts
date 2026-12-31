// Text to speech on this computer: the app's own `kokoro-synth` sidecar, kept
// warm, speaking a Piper or a Kokoro voice. Its protocol is in
// rust/kokoro-synth/src/main.rs: a `{"text": ...}` line in, `[u32le
// length][s16le mono PCM]` frames out, a zero-length frame ending each
// utterance, in the order asked. The session feeds it a sentence at a time.
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { basename } from "node:path";

import { AudioByteStream, shortuuid, tts } from "@livekit/agents";

import type { SidecarTts } from "./config.ts";

type Utterance = { onPcm: (pcm: Buffer) => void; done: () => void; fail: (error: Error) => void; dropped: boolean };

const READY_TIMEOUT_MS = 60_000;

/** One warm sidecar. An utterance given up on is still read to its end frame, to keep the framing. */
export class Sidecar {
  #proc: ChildProcessWithoutNullStreams | null = null;
  #ready: Promise<void> | null = null;
  #open: Utterance[] = [];
  #pending: Buffer = Buffer.alloc(0);
  readonly #opts: SidecarTts;

  constructor(opts: SidecarTts) {
    this.#opts = opts;
  }

  /** Loads the model, so the first sentence does not wait for it. */
  warm(): Promise<void> {
    this.#ready ??= this.#start();
    return this.#ready;
  }

  async speak(text: string, onPcm: (pcm: Buffer) => void, signal?: AbortSignal): Promise<void> {
    await this.warm();
    const proc = this.#proc;
    if (!proc) throw new Error("the speech sidecar is not running");
    if (signal?.aborted) return;
    await new Promise<void>((resolve, reject) => {
      const utterance: Utterance = { onPcm, done: resolve, fail: reject, dropped: false };
      signal?.addEventListener(
        "abort",
        () => {
          utterance.dropped = true;
          resolve();
        },
        { once: true },
      );
      this.#open.push(utterance);
      proc.stdin.write(`${JSON.stringify({ text })}\n`);
    });
  }

  /** Whether a sentence is being made now, so the next one is not what the caller is waiting to hear. */
  get busy(): boolean {
    return this.#open.length > 0;
  }

  close(): void {
    this.#stop(new Error("the speech sidecar was closed"));
  }

  #start(): Promise<void> {
    const o = this.#opts;
    const args = o.engine === "piper" ? ["--piper", "--model", o.model] : ["--model", o.model, "--voice", o.voice];
    args.push("--speed", o.speed.toFixed(2));
    // A British Kokoro voice (`bf_`, `bm_`) reads with the sidecar's en-GB dictionary.
    if (o.engine === "kokoro" && basename(o.voice).startsWith("b")) args.push("--gb");
    const proc = spawn(o.exe, args, { stdio: "pipe", windowsHide: true });
    this.#proc = proc;
    proc.stdin.on("error", () => undefined);
    // Only the running sidecar's audio: a late chunk from one that ended would break the framing of the next.
    proc.stdout.on("data", (bytes: Buffer) => this.#proc === proc && this.#read(bytes));
    return new Promise<void>((resolve, reject) => {
      // Stopped as well as failed, so the next sentence starts a fresh one instead of waiting on this one for good.
      const timer = setTimeout(() => {
        gone(new Error("the speech sidecar did not load its model in time"));
        proc.kill();
      }, READY_TIMEOUT_MS);
      let line = "";
      proc.stderr.setEncoding("utf8");
      proc.stderr.on("data", (text: string) => {
        line += text;
        let at;
        while ((at = line.indexOf("\n")) >= 0) {
          const one = line.slice(0, at).trim();
          line = line.slice(at + 1);
          if (one.startsWith("READY")) {
            clearTimeout(timer);
            resolve();
          }
        }
      });
      const gone = (error: Error) => {
        clearTimeout(timer);
        reject(error);
        if (this.#proc === proc) this.#stop(error);
      };
      proc.on("error", (e) => gone(new Error(`the speech sidecar at ${o.exe} would not start: ${String(e)}`)));
      proc.on("exit", (code) => gone(new Error(`the speech sidecar exited (${code})`)));
    });
  }

  #read(bytes: Buffer): void {
    this.#pending = this.#pending.length ? Buffer.concat([this.#pending, bytes]) : bytes;
    while (this.#pending.length >= 4) {
      const size = this.#pending.readUInt32LE(0);
      if (this.#pending.length < 4 + size) break;
      const payload = this.#pending.subarray(4, 4 + size);
      this.#pending = this.#pending.subarray(4 + size);
      const head = this.#open[0];
      if (!head) continue;
      if (size > 0) {
        if (!head.dropped) head.onPcm(Buffer.from(payload));
        continue;
      }
      this.#open.shift();
      head.done();
    }
  }

  #stop(error: Error): void {
    const proc = this.#proc;
    this.#proc = null;
    this.#ready = null;
    this.#pending = Buffer.alloc(0);
    for (const utterance of this.#open.splice(0)) utterance.fail(error);
    try {
      proc?.kill();
    } catch {
      // Already gone.
    }
  }
}

export class SidecarTTS extends tts.TTS {
  label = "commandslate.SidecarTTS";
  readonly #opts: SidecarTts;
  readonly sidecar: Sidecar;

  constructor(opts: SidecarTts, sidecar = new Sidecar(opts)) {
    super(opts.sampleRate, 1, { streaming: false });
    this.#opts = opts;
    this.sidecar = sidecar;
  }

  override get model(): string {
    return this.#opts.engine;
  }

  override get provider(): string {
    return "kokoro-synth";
  }

  override prewarm(): void {
    void this.sidecar.warm().catch(() => undefined);
  }

  synthesize(text: string, connOptions?: ConstructorParameters<typeof tts.ChunkedStream>[2], abortSignal?: AbortSignal): tts.ChunkedStream {
    return new SidecarStream(this, text, connOptions, abortSignal);
  }

  // The session wraps this in its sentence tokenizer.
  stream(): tts.SynthesizeStream {
    throw new Error("SidecarTTS speaks whole sentences");
  }

  override async close(): Promise<void> {
    this.sidecar.close();
  }
}

/** Quieter than this, of 32768, is silence. */
const SILENCE = 200;

/**
 * An utterance without the silence the model pads it with (about 0.3 s
 * before and 0.45 s after), which makes a reply start late and halt between
 * sentences. A little is kept ahead of the first sound, for a soft
 * consonant, and [tailMs] of quiet follows the last.
 */
export function trimmed(pcm: Buffer, rate: number, tailMs: number): Buffer {
  const samples = pcm.length >> 1;
  let first = 0;
  while (first < samples && Math.abs(pcm.readInt16LE(first * 2)) < SILENCE) first++;
  if (first === samples) return pcm;
  let last = samples - 1;
  while (last > first && Math.abs(pcm.readInt16LE(last * 2)) < SILENCE) last--;
  const from = Math.max(0, first - Math.round(rate * 0.03));
  const tail = Math.round((rate * tailMs) / 1000);
  const to = Math.min(samples, last + 1 + tail);
  // A voice that ends sooner than the pause is given the rest of it.
  return Buffer.concat([pcm.subarray(from * 2, to * 2), Buffer.alloc((last + 1 + tail - to) * 2)]);
}

/** The pause kept after a sentence, and after a clause cut from one. */
const SENTENCE_PAUSE_MS = 280;
const CLAUSE_PAUSE_MS = 120;

/**
 * A long sentence as its opening clause and the rest. The model makes a whole
 * utterance before any of it is heard, in time that grows with its length, so
 * a reply's first sound comes sooner from a clause.
 */
export function clauses(text: string): string[] {
  if (text.length < 60) return [text];
  const cut = /[,;:\u2014]\s/.exec(text.slice(20));
  if (!cut) return [text];
  const at = 20 + cut.index + 1;
  return text.length - at < 15 ? [text] : [text.slice(0, at), text.slice(at).trim()];
}

class SidecarStream extends tts.ChunkedStream {
  label = "commandslate.SidecarStream";
  readonly #tts: SidecarTTS;
  readonly #text: string;
  readonly #signal: AbortSignal | undefined;

  constructor(owner: SidecarTTS, text: string, connOptions?: ConstructorParameters<typeof tts.ChunkedStream>[2], abortSignal?: AbortSignal) {
    super(text, owner, connOptions, abortSignal);
    this.#tts = owner;
    // Written as one word the name is mispronounced; it is two when spoken.
    this.#text = text.replace(/command\s?slate/gi, "Command Slate");
    this.#signal = abortSignal;
  }

  protected async run(): Promise<void> {
    const requestId = shortuuid();
    const rate = this.#tts.sampleRate;
    const frames = new AudioByteStream(rate, 1);
    // One frame is held back so the last can be marked final.
    let held: ReturnType<AudioByteStream["flush"]>[number] | undefined;
    const put = (next: typeof held, final: boolean) => {
      if (held) this.queue.put({ requestId, segmentId: requestId, frame: held, final });
      held = next;
    };
    try {
      // Only the sentence a reply opens with is waited for; the rest are made while it plays.
      const parts = this.#tts.sidecar.busy ? [this.#text] : clauses(this.#text);
      // All asked for at once, so the second is being made while the first is heard.
      const made = parts.map((part) => {
        const pcm: Buffer[] = [];
        return this.#tts.sidecar.speak(part, (bytes) => pcm.push(bytes), this.#signal).then(() => Buffer.concat(pcm));
      });
      for (const [i, one] of made.entries()) {
        const pcm = trimmed(await one, rate, i < made.length - 1 ? CLAUSE_PAUSE_MS : SENTENCE_PAUSE_MS);
        for (const frame of frames.write(pcm.buffer.slice(pcm.byteOffset, pcm.byteOffset + pcm.byteLength) as ArrayBuffer)) put(frame, false);
      }
      for (const frame of frames.flush()) put(frame, false);
      put(undefined, true);
    } finally {
      this.queue.close();
    }
  }
}
