// A warm TTS sidecar: one `kokoro-synth` per process config (a Kokoro voice,
// or with `--piper` a Piper voice), fed `{"text": ...}` lines on stdin. Its
// stdout is framed as `[u32le length][payload]` chunks of s16le mono PCM,
// with a zero-length frame ending every utterance; stderr says READY (Piper:
// `READY rate=<hz>`) once the model is loaded. Utterances are answered in
// order. An interrupted one stays queued, swallowing its frames, while the
// next one waits behind it.
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";

import type { VoiceSynth } from "../../shared/bridge.ts";
import { KOKORO_SAMPLE_RATE } from "../../shared/kokoroVoices.ts";
import { ttsLog } from "./paths.ts";

/** [voice] names it in the log; [args] decide whether the warm process can be reused. */
export type SynthConfig = { exe: string; args: string[]; voice: string };

const READY_TIMEOUT_MS = 60_000;
const UTTERANCE_TIMEOUT_MS = 90_000;
/** Consecutive process failures before the engine is written off for the run. */
const MAX_FAILURES = 3;

type Utterance = { chunks: Buffer[]; answer: (result: VoiceSynth) => void; abandoned: boolean; timer?: NodeJS.Timeout };

const same = (a: SynthConfig, b: SynthConfig) => a.exe === b.exe && a.args.length === b.args.length && a.args.every((arg, i) => arg === b.args[i]);

export class SynthEngine {
  private proc: ChildProcessWithoutNullStreams | null = null;
  private config: SynthConfig | null = null;
  private rate = KOKORO_SAMPLE_RATE;
  private starting: Promise<ChildProcessWithoutNullStreams | null> | null = null;
  private open: Utterance[] = [];
  private pending: Buffer = Buffer.alloc(0);
  private failures = 0;
  /** Bumped by every interrupt, so a speak waiting on a spawn gives up. */
  private epoch = 0;
  private disposed = false;

  /** [name] is the engine as the log calls it. */
  constructor(private readonly name: string) {}

  /** False once written off; the caller goes to the OS voice. */
  get available(): boolean {
    return !this.disposed && this.failures < MAX_FAILURES;
  }

  get failed(): boolean {
    return this.failures >= MAX_FAILURES;
  }

  async speak(text: string, config: SynthConfig): Promise<VoiceSynth> {
    if (!this.available) return { state: "failed" };
    const epoch = this.epoch;
    const proc = await this.ensure(config);
    if (!proc) return { state: "failed" };
    if (epoch !== this.epoch) return { state: "interrupted" };
    return new Promise<VoiceSynth>((resolve) => {
      const utt: Utterance = { chunks: [], abandoned: false, answer: resolve };
      utt.timer = setTimeout(() => {
        ttsLog(`${this.name} produced no end frame - killing the warm sidecar.`);
        this.fail();
      }, UTTERANCE_TIMEOUT_MS);
      this.open.push(utt);
      try {
        proc.stdin.write(`${JSON.stringify({ text })}\n`);
      } catch (e) {
        ttsLog(`${this.name} stdin write failed: ${String(e)}`);
        this.fail();
      }
    });
  }

  /** Answers every open utterance `interrupted`; their frames are still read and dropped. */
  interrupt(): void {
    this.epoch++;
    for (const utt of this.open) {
      if (utt.abandoned) continue;
      utt.abandoned = true;
      utt.chunks = [];
      utt.answer({ state: "interrupted" });
    }
  }

  /** Stops the warm process without a strike, so the other engine has the memory. */
  release(): void {
    if (!this.proc && !this.starting) return;
    this.interrupt();
    this.kill();
  }

  dispose(): void {
    this.disposed = true;
    this.interrupt();
    this.kill();
  }

  private ensure(config: SynthConfig): Promise<ChildProcessWithoutNullStreams | null> {
    if (this.proc && this.config && same(this.config, config)) return Promise.resolve(this.proc);
    if (this.starting) return this.starting.then((p) => (p && this.config && same(this.config, config) ? p : this.ensure(config)));
    // A new voice or speed is a new process; the old one's open utterances end with it.
    this.kill();
    this.starting = this.spawn(config).finally(() => (this.starting = null));
    return this.starting;
  }

  private spawn(config: SynthConfig): Promise<ChildProcessWithoutNullStreams | null> {
    const started = Date.now();
    let proc: ChildProcessWithoutNullStreams;
    try {
      proc = spawn(config.exe, config.args, { stdio: "pipe", windowsHide: true });
    } catch (e) {
      ttsLog(`${this.name} sidecar at ${config.exe} would not start: ${String(e)}. A found-but-unstartable sidecar is usually built for another CPU architecture; rebuild it with tool/build_kokoro_synth.sh.`);
      this.strike();
      return Promise.resolve(null);
    }
    this.proc = proc;
    this.config = config;
    this.rate = KOKORO_SAMPLE_RATE;
    this.pending = Buffer.alloc(0);
    proc.stdin.on("error", () => undefined);
    proc.stdout.on("data", (bytes: Buffer) => this.onBytes(proc, bytes));
    return new Promise((resolve) => {
      let ready = false;
      const done = (ok: boolean) => {
        if (ready) return;
        ready = true;
        clearTimeout(timer);
        if (ok) ttsLog(`warm ${this.name} sidecar started in ${Date.now() - started}ms (${config.voice}).`);
        else if (this.proc === proc) this.fail();
        resolve(ok ? proc : null);
      };
      const timer = setTimeout(() => {
        ttsLog(`${this.name} sidecar did not report READY in time.`);
        done(false);
      }, READY_TIMEOUT_MS);
      let line = "";
      proc.stderr.setEncoding("utf8");
      proc.stderr.on("data", (text: string) => {
        line += text;
        let at;
        while ((at = line.indexOf("\n")) >= 0) {
          const one = line.slice(0, at).replace(/\r$/, "");
          line = line.slice(at + 1);
          const readyLine = /^READY(?: rate=(\d+))?$/.exec(one);
          if (readyLine) {
            if (readyLine[1] && this.proc === proc) this.rate = Number(readyLine[1]);
            done(true);
          } else if (!one.startsWith("SPOKE ")) ttsLog(`${this.name}-synth: ${one}`);
        }
      });
      proc.on("error", (e) => {
        ttsLog(`${this.name} sidecar at ${config.exe} would not start: ${String(e)}`);
        done(false);
      });
      proc.on("exit", (code) => {
        // Killed for a new config or a release while loading: its waiters move on now, without a strike.
        if (this.proc !== proc) return done(false);
        ttsLog(`warm ${this.name} sidecar exited unexpectedly (${code}).`);
        if (!ready) done(false);
        else this.fail();
      });
    });
  }

  private onBytes(proc: ChildProcessWithoutNullStreams, bytes: Buffer): void {
    if (this.proc !== proc) return;
    this.pending = this.pending.length ? Buffer.concat([this.pending, bytes]) : bytes;
    while (this.pending.length >= 4) {
      const size = this.pending.readUInt32LE(0);
      if (this.pending.length < 4 + size) break;
      const payload = this.pending.subarray(4, 4 + size);
      this.pending = this.pending.subarray(4 + size);
      const head = this.open[0];
      if (!head) continue;
      if (size > 0) {
        if (!head.abandoned) head.chunks.push(Buffer.from(payload));
        continue;
      }
      this.open.shift();
      clearTimeout(head.timer);
      this.failures = 0;
      if (!head.abandoned) head.answer({ state: "spoken", pcm: new Uint8Array(Buffer.concat(head.chunks)), sampleRate: this.rate });
    }
  }

  /** Fails the open utterances and counts a strike; the next speak respawns. */
  private fail(): void {
    this.kill();
    this.strike();
  }

  private strike(): void {
    this.failures++;
    if (this.failures >= MAX_FAILURES) ttsLog(`${this.name} written off after ${this.failures} consecutive failures - falling back to the OS voice.`);
  }

  private kill(): void {
    const proc = this.proc;
    this.proc = null;
    this.config = null;
    for (const utt of this.open.splice(0)) {
      clearTimeout(utt.timer);
      if (!utt.abandoned) utt.answer({ state: "failed" });
    }
    if (proc) {
      try {
        proc.kill();
      } catch {
        // Already gone.
      }
    }
  }
}
