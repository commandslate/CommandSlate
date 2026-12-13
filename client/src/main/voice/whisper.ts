// Dictation's whisper.cpp runtime: a
// warm `whisper-server` on loopback per distinct decode settings (two at
// most, least recently used dropped), falling back to one `whisper-cli` per
// call. A server is marked under `<models>/servers/<pid>` with this app's
// pid, so the next run ends one a crash left behind.
import { execFile, spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { DictationOptions } from "../../shared/bridge.ts";
import { whisperBinDir, whisperModel, whisperModelsDir } from "./paths.ts";

const MAX_WARM = 2;
const READY_TIMEOUT_MS = 30_000;
const TRANSCRIBE_TIMEOUT_MS = 120_000;

const exeName = (name: string) => (process.platform === "win32" ? `${name}.exe` : name);

/** The shared decode flags, for the CLI and the server alike. */
function decodeArgs(o: DictationOptions): string[] {
  const prompt = o.initialPrompt.trim();
  return [
    "-nt",
    "-l",
    "en",
    "-t",
    String(o.threads),
    "-bs",
    String(o.beamSize),
    "-nth",
    o.noSpeechThreshold.toFixed(2),
    ...(o.temperatureFallback ? [] : ["-nf"]),
    ...(o.suppressNonSpeech ? ["-sns"] : []),
    ...(prompt ? ["--prompt", prompt] : []),
  ];
}

/** One warm server per these; decode settings are launch flags only. */
const settingsKey = (o: DictationOptions) =>
  `${o.threads}|${o.beamSize}|${o.temperatureFallback}|${o.suppressNonSpeech}|${o.noSpeechThreshold.toFixed(2)}|${o.initialPrompt.trim()}`;

/** Whisper's text with timestamps, blank-audio marks and runs of space taken out. */
function cleanTranscript(raw: string): string {
  return raw
    .split(/\r?\n/)
    .map((l) => l.replace(/^\s*\[[0-9:.\s\->]+\]\s*/, "").trim())
    .filter((l) => l && !/^[[(](blank_audio|silence|music)[\])]$/i.test(l))
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
}

const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const probe = createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const address = probe.address();
      probe.close(() => (typeof address === "object" && address ? resolve(address.port) : reject(new Error("no port"))));
    });
  });

/** The command [pid] runs, or null when there is no such process. */
const commandOf = (pid: number) =>
  new Promise<string | null>((resolve) => {
    const [cmd, args] = process.platform === "win32" ? ["tasklist", ["/FI", `PID eq ${pid}`, "/NH", "/FO", "CSV"]] : ["ps", ["-p", String(pid), "-o", "comm="]];
    execFile(cmd, args, (_, out) => {
      const text = String(out ?? "").trim();
      resolve(process.platform === "win32" ? (text.includes(`"${pid}"`) ? text : null) : text || null);
    });
  });

class WarmServer {
  dead = false;
  constructor(
    private readonly proc: ChildProcess,
    readonly port: number,
    private readonly marker: string | null,
  ) {
    proc.on("exit", () => {
      this.dead = true;
      this.unmark();
    });
  }

  private unmark(): void {
    if (this.marker) rmSync(this.marker, { force: true });
  }

  async waitReady(): Promise<void> {
    const until = Date.now() + READY_TIMEOUT_MS;
    while (Date.now() < until) {
      if (this.dead) throw new Error("whisper-server exited during startup");
      try {
        const response = await fetch(`http://127.0.0.1:${this.port}/`, { signal: AbortSignal.timeout(500) });
        await response.arrayBuffer();
        return;
      } catch {
        await new Promise((r) => setTimeout(r, 200));
      }
    }
    throw new Error("whisper-server did not become ready in time");
  }

  async transcribe(wav: Uint8Array): Promise<string> {
    if (this.dead) throw new Error("whisper-server process is gone");
    const form = new FormData();
    form.append("file", new Blob([new Uint8Array(wav)], { type: "audio/wav" }), "audio.wav");
    form.append("response-format", "json");
    const response = await fetch(`http://127.0.0.1:${this.port}/inference`, { method: "POST", body: form, signal: AbortSignal.timeout(TRANSCRIBE_TIMEOUT_MS) });
    const text = await response.text();
    if (response.status !== 200) throw new Error(`whisper-server /inference ${response.status}`);
    const decoded = JSON.parse(text) as { text?: unknown };
    return typeof decoded.text === "string" ? decoded.text : "";
  }

  dispose(): void {
    if (this.dead) return;
    this.dead = true;
    this.proc.kill();
    this.unmark();
  }
}

export class WhisperService {
  /** Least recently used first. */
  private servers = new Map<string, WarmServer>();
  private starting = new Map<string, Promise<WarmServer | null>>();
  private startFailed = new Set<string>();
  private reaped: Promise<void> | null = null;
  private loading = 0;

  constructor(
    private readonly dataDir: string,
    private readonly onLoading: (count: number) => void,
  ) {}

  /** Starts (or finds) the server for [options] without transcribing. */
  async warm(options: DictationOptions): Promise<boolean> {
    return (await this.serverFor(options)) !== null;
  }

  async transcribe(wav: Uint8Array, options: DictationOptions): Promise<string> {
    const bin = whisperBinDir();
    const cli = bin ? join(bin, exeName("whisper-cli")) : null;
    if (!bin || !cli || !existsSync(cli)) throw new Error("whisper-cli not found. Run tool/fetch_whisper.sh.");
    const model = whisperModel(this.dataDir);
    if (!model) throw new Error("The speech model is not downloaded.");
    const server = await this.serverFor(options);
    if (server) {
      try {
        return cleanTranscript(await server.transcribe(wav));
      } catch {
        server.dispose();
        this.servers.delete(settingsKey(options));
      }
    }
    return this.cli(cli, bin, model, wav, options);
  }

  dispose(): void {
    for (const server of this.servers.values()) server.dispose();
    this.servers.clear();
  }

  private async cli(cli: string, bin: string, model: string, wav: Uint8Array, options: DictationOptions): Promise<string> {
    const dir = await mkdtemp(join(tmpdir(), "commandslate-dictation-"));
    try {
      const wavPath = join(dir, "take.wav");
      const outBase = join(dir, "take");
      await writeFile(wavPath, wav);
      const stdout = await new Promise<string>((resolve, reject) => {
        // On Windows the exe loads its DLLs from beside itself.
        execFile(cli, ["-m", model, "-f", wavPath, "-otxt", "-of", outBase, ...decodeArgs(options)], { cwd: bin, maxBuffer: 8 * 1024 * 1024 }, (error, out, err) => {
          if (error) reject(new Error(`whisper-cli exited ${error.code ?? "?"}:\n${String(err)}`.trim()));
          else resolve(String(out));
        });
      });
      const txt = `${outBase}.txt`;
      return cleanTranscript(existsSync(txt) ? await readFile(txt, "utf8") : stdout);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }

  private serverFor(options: DictationOptions): Promise<WarmServer | null> {
    const bin = whisperBinDir();
    const exe = bin ? join(bin, exeName("whisper-server")) : null;
    const model = whisperModel(this.dataDir);
    if (!bin || !exe || !existsSync(exe) || !model) return Promise.resolve(null);
    const key = settingsKey(options);
    if (this.startFailed.has(key)) return Promise.resolve(null);
    const have = this.servers.get(key);
    if (have && !have.dead) {
      this.servers.delete(key);
      this.servers.set(key, have);
      return Promise.resolve(have);
    }
    const already = this.starting.get(key);
    if (already) return already;
    const start = this.start(key, exe, bin, model, options).finally(() => this.starting.delete(key));
    this.starting.set(key, start);
    return start;
  }

  private async start(key: string, exe: string, bin: string, model: string, options: DictationOptions): Promise<WarmServer | null> {
    this.onLoading(++this.loading);
    try {
      const markers = join(whisperModelsDir(this.dataDir), "servers");
      await (this.reaped ??= this.reapOrphans(markers));
      const port = await freePort();
      // Loopback only, never the LAN.
      const proc = spawn(exe, ["-m", model, "--host", "127.0.0.1", "--port", String(port), ...decodeArgs(options)], { cwd: bin, stdio: "ignore", windowsHide: true });
      let marker: string | null = null;
      if (proc.pid) {
        try {
          mkdirSync(markers, { recursive: true });
          marker = join(markers, String(proc.pid));
          writeFileSync(marker, String(process.pid));
        } catch {
          marker = null;
        }
      }
      const server = new WarmServer(proc, port, marker);
      proc.on("error", () => (server.dead = true));
      try {
        await server.waitReady();
      } catch (e) {
        server.dispose();
        throw e;
      }
      this.servers.set(key, server);
      while (this.servers.size > MAX_WARM) {
        const [oldest, evicted] = this.servers.entries().next().value as [string, WarmServer];
        this.servers.delete(oldest);
        evicted.dispose();
      }
      return server;
    } catch {
      this.startFailed.add(key);
      return null;
    } finally {
      this.onLoading(--this.loading);
    }
  }

  /** Ends the servers an earlier run left behind; one whose app still runs is left. */
  private async reapOrphans(markers: string): Promise<void> {
    try {
      if (!existsSync(markers)) return;
      for (const name of readdirSync(markers)) {
        const server = Number.parseInt(name, 10);
        const owner = Number.parseInt(readFileSync(join(markers, name), "utf8").trim(), 10);
        if (!Number.isFinite(server) || !Number.isFinite(owner)) continue;
        if (owner === process.pid || (await commandOf(owner)) !== null) continue;
        // The pid may be another program's by now.
        const command = await commandOf(server);
        if (command?.includes("whisper-server")) {
          try {
            process.kill(server);
          } catch {
            // Already gone.
          }
        }
        rmSync(join(markers, name), { force: true });
      }
    } catch {
      // A server left behind costs memory, nothing else.
    }
  }
}
