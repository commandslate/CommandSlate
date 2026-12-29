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
    proc.stdout.on("data", (bytes: Buffer) => this.#read(bytes));
    return new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("the speech sidecar did not load its model in time")), READY_TIMEOUT_MS);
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
    const frames = new AudioByteStream(this.#tts.sampleRate, 1);
    // One frame is held back so the last can be marked final.
    let held: ReturnType<AudioByteStream["flush"]>[number] | undefined;
    const put = (next: typeof held, final: boolean) => {
      if (held) this.queue.put({ requestId, segmentId: requestId, frame: held, final });
      held = next;
    };
    try {
      await this.#tts.sidecar.speak(
        this.#text,
        (pcm) => {
          for (const frame of frames.write(pcm.buffer.slice(pcm.byteOffset, pcm.byteOffset + pcm.byteLength) as ArrayBuffer)) put(frame, false);
        },
        this.#signal,
      );
      for (const frame of frames.flush()) put(frame, false);
      put(undefined, true);
    } finally {
      this.queue.close();
    }
  }
}
