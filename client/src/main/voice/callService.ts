// The voice call, as Settings > Voice turns it on: off until asked, then
// installed (`callInstall.ts`), then run only around a call. A call starts
// the LiveKit server, llama.cpp's server on the chosen model, whisper.cpp's
// server and the voice agent, all bound to this computer; they stop a few
// minutes after the last call ends, on turning it off, and on quit.
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { chmodSync, createWriteStream, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync, type WriteStream } from "node:fs";
import { createConnection, createServer } from "node:net";
import { basename, join } from "node:path";

import type { VoiceCallJoin } from "../../shared/bridge.ts";
import { KOKORO_DEFAULT_VOICE, KOKORO_MODEL, kokoroVoice, kokoroVoiceUrl, WHISPER_MODEL } from "../../shared/kokoroVoices.ts";
import { ElevenRefused, elevenVoices } from "./elevenLabs.ts";
import { piperVoice, piperVoiceUrls } from "../../shared/piperVoices.ts";
import { VOICE_CALL_DEFAULTS, VOICE_CALL_CLAUDE_MODELS, VOICE_CALL_MODELS, VOICE_CALL_PIPER_VOICES, VOICE_CALL_WHISPER, voiceCallModel, type ElevenVoice, type VoiceCallKeyService, type VoiceCallSettings, type VoiceCallStatus, type VoiceCallStep } from "../../shared/voiceCall.ts";
import type { CallKey } from "./callKey.ts";
import { anthropicCli, signedInAnt, signIn } from "./claudeSignIn.ts";
import { loopback, roomToken } from "./call.ts";
import {
  agentInstalled,
  agentNode,
  installNode,
  installAgent,
  installedBytes,
  installLanguageModel,
  installLivekit,
  installLlama,
  languageModel,
  livekitServer,
  llamaServer,
  placeAgent,
  removeInstall,
  voiceCallSupported,
  voiceDir,
} from "./callInstall.ts";
import { cancelDownload, downloadFiles } from "./downloads.ts";
import { kokoroDataDir, kokoroModel, kokoroOnDisk, kokoroSidecar, kokoroVoicesDir, piperOnDisk, piperVoicesDir, whisperBinDir, whisperModel, whisperModelsDir } from "./paths.ts";

/** The servers outlive a call by this long, so the next one starts at once. */
const IDLE_MS = 5 * 60 * 1000;
const START_MS = 90_000;

const exe = (name: string) => (process.platform === "win32" ? `${name}.exe` : name);

const listening = (port: number) =>
  new Promise<boolean>((resolve) => {
    const socket = createConnection({ port, host: "127.0.0.1" });
    socket.once("connect", () => (socket.destroy(), resolve(true)));
    socket.once("error", () => resolve(false));
  });

/** A port nothing holds, for a server only this process's children reach. */
const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close(() => (address && typeof address === "object" ? resolve(address.port) : reject(new Error("No free port."))));
    });
  });

/**
 * Stops a server and whatever it started, at once: none of them holds
 * anything worth a clean shutdown, and a polite one can outlive the app.
 */
function end(child: ChildProcess): void {
  if (child.pid === undefined || child.exitCode !== null) return;
  try {
    if (process.platform === "win32") spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true }).on("error", () => child.kill());
    else process.kill(-child.pid, "SIGKILL");
  } catch {
    child.kill("SIGKILL");
  }
}

type Stray = { pid: number; name: string };

/** Whether [pid] is still the program started from [name]: a number is handed to another program once its own has gone. */
function stillRuns({ pid, name }: Stray): boolean {
  // Windows names only the program's file; elsewhere the whole path it was started from is matched.
  if (process.platform === "win32") {
    const asked = spawnSync("tasklist", ["/FI", `PID eq ${pid}`, "/FO", "CSV", "/NH"], { encoding: "utf8", windowsHide: true });
    return asked.status === 0 && (asked.stdout ?? "").toLowerCase().includes(basename(name).toLowerCase());
  }
  const asked = spawnSync("ps", ["-p", String(pid), "-o", "command="], { encoding: "utf8" });
  return asked.status === 0 && (asked.stdout ?? "").trim().startsWith(name);
}

/**
 * Stops the servers a run of the app that crashed or was killed left behind,
 * from the list it kept. Left alone they hold the call's port, and every
 * later call fails.
 */
function endStrays(file: string): void {
  let strays: Stray[] = [];
  try {
    const read: unknown = JSON.parse(readFileSync(file, "utf8"));
    if (Array.isArray(read)) strays = read.filter((s): s is Stray => Number.isInteger(s?.pid) && s.pid > 1 && typeof s?.name === "string" && s.name !== "");
  } catch {
    return;
  }
  for (const stray of strays) {
    if (!stillRuns(stray)) continue;
    try {
      if (process.platform === "win32") spawnSync("taskkill", ["/pid", String(stray.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
      else process.kill(-stray.pid, "SIGKILL");
    } catch {
      // Gone between the look and the kill.
    }
  }
  rmSync(file, { force: true });
}

const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

const words = (e: unknown) => (e instanceof Error ? e.message : String(e));

function validSettings(raw: unknown): VoiceCallSettings {
  const from = (raw && typeof raw === "object" ? raw : {}) as Partial<Record<keyof VoiceCallSettings, unknown>>;
  const port = Number(from.port);
  return {
    enabled: from.enabled === true,
    answer: from.answer === "claude" ? "claude" : "local",
    model: VOICE_CALL_MODELS.some((m) => m.id === from.model) ? (from.model as string) : VOICE_CALL_DEFAULTS.model,
    claudeModel: VOICE_CALL_CLAUDE_MODELS.some((id) => id === from.claudeModel) ? (from.claudeModel as string) : VOICE_CALL_DEFAULTS.claudeModel,
    hear: from.hear === "elevenlabs" ? "elevenlabs" : "local",
    speak: from.speak === "elevenlabs" ? "elevenlabs" : "local",
    // ElevenLabs' ids are letters and digits; anything else never reaches its address.
    elevenVoice: typeof from.elevenVoice === "string" && /^[A-Za-z0-9]{1,64}$/.test(from.elevenVoice) ? from.elevenVoice : "",
    elevenDelivery: from.elevenDelivery === "natural" || from.elevenDelivery === "steady" ? from.elevenDelivery : "expressive",
    voice: typeof from.voice === "string" && (kokoroVoice(from.voice) || VOICE_CALL_PIPER_VOICES.some((voice) => voice.id === from.voice)) ? from.voice : "",
    // The two ports after it carry the audio.
    port: Number.isInteger(port) && port >= 1024 && port <= 65533 ? port : VOICE_CALL_DEFAULTS.port,
  };
}

export class VoiceCallService {
  private settings: VoiceCallSettings;
  private state: VoiceCallStatus["state"] = "off";
  private step: VoiceCallStep | undefined;
  private received = 0;
  private total = 0;
  private error: string | undefined;
  private diskBytes = 0;
  /** The install under way; aborted by turning the call off or changing what it fetches. */
  private installing: AbortController | null = null;
  private children: ChildProcess[] = [];
  private starting: Promise<void> | null = null;
  private log: WriteStream | null = null;
  private calls = 0;
  /** A key was saved or forgotten since the servers started: they stop with the call, so the next starts on the new one. */
  private keysMoved = false;
  private idle: NodeJS.Timeout | null = null;
  private told = 0;

  constructor(
    private readonly dataDir: string,
    /** Waits for a dev run's borrowed speech model, so it is not fetched twice. */
    private readonly speechReady: Promise<void>,
    private readonly tell: (status: VoiceCallStatus) => void,
    private readonly claudeKey: CallKey,
    private readonly elevenKey: CallKey,
  ) {
    this.settings = this.read();
    this.diskBytes = installedBytes(dataDir);
    if (this.settings.enabled) void this.install();
    // Anthropic's CLI is run only for a call that would use it: nothing of the call runs before it is turned on.
    if (this.settings.enabled && this.settings.answer === "claude") void this.checkSignIn();
  }

  private get file() {
    return join(voiceDir(this.dataDir), "call-settings.json");
  }

  private read(): VoiceCallSettings {
    try {
      return validSettings(JSON.parse(readFileSync(this.file, "utf8")));
    } catch {
      return { ...VOICE_CALL_DEFAULTS };
    }
  }

  status(): VoiceCallStatus {
    return {
      settings: this.settings,
      supported: voiceCallSupported(),
      state: this.state,
      step: this.state === "installing" ? this.step : undefined,
      received: this.state === "installing" ? this.received : undefined,
      total: this.state === "installing" ? this.total : undefined,
      error: this.state === "failed" ? this.error : undefined,
      keySet: this.claudeKey.has(),
      signIn: this.signInState,
      speakKeySet: this.elevenKey.has(),
      elevenVoices: this.elevenVoices,
      elevenRefusal: this.elevenRefusal,
      diskBytes: this.diskBytes,
    };
  }

  private set(state: VoiceCallStatus["state"], error?: string): void {
    this.state = state;
    this.error = error;
    this.tell(this.status());
  }

  /** Saves what the operator changed, then installs, restarts or stops to match. */
  configure(patch: Partial<VoiceCallSettings>): VoiceCallStatus {
    const next = validSettings({ ...this.settings, ...patch });
    if (!voiceCallSupported()) next.enabled = false;
    this.settings = next;
    mkdirSync(voiceDir(this.dataDir), { recursive: true });
    writeFileSync(this.file, `${JSON.stringify(next, null, 2)}\n`);
    this.installing?.abort();
    this.installing = null;
    // Whatever runs was started on the old choices.
    this.stop();
    if (next.enabled) void this.install();
    else this.set("off");
    this.askVoices(true);
    return this.status();
  }

  /** Saves one of the operator's API keys, or forgets it. A call under way keeps the one it started with; the next has this one. */
  setKey(key: string | null, service: VoiceCallKeyService): VoiceCallStatus {
    (service === "elevenlabs" ? this.elevenKey : this.claudeKey).set(key?.trim() || null);
    if (service === "elevenlabs") this.askVoices(true);
    if (this.state === "starting") this.keysMoved = true;
    else if (this.state === "running") {
      if (this.calls > 0) this.keysMoved = true;
      else this.rest();
    }
    // A start that failed for want of this key is tried again by the next call.
    if (this.state === "failed" && !this.installing && this.installed()) this.state = "ready";
    this.tell(this.status());
    return this.status();
  }

  private elevenVoices: ElevenVoice[] = [];
  private elevenRefusal: VoiceCallStatus["elevenRefusal"];
  private voicesAsked = 0;

  /** Asks ElevenLabs for the account's voices again, unless it was just asked and nothing changed: Settings asks each time its list is opened. */
  private askVoices(changed = false): void {
    const key = this.settings.speak === "elevenlabs" ? this.elevenKey.get() : null;
    if (!key) {
      this.elevenVoices = [];
      this.elevenRefusal = undefined;
      return;
    }
    if (!changed && Date.now() - this.voicesAsked < 3_000) return;
    this.voicesAsked = Date.now();
    void elevenVoices(key).then(
      (voices) => {
        this.elevenVoices = voices;
        this.elevenRefusal = undefined;
        this.tell(this.status());
      },
      // The list stays as it was and the default voice still speaks; Settings says why the rest are missing.
      (e) => {
        this.elevenRefusal = e instanceof ElevenRefused ? e.why : "unreachable";
        this.tell(this.status());
      },
    );
  }

  /** The status, as Settings asks for it: the voice list is looked at again. */
  look(): VoiceCallStatus {
    this.askVoices();
    return this.status();
  }

  private signInState: VoiceCallStatus["signIn"] = "unavailable";

  /** Looks again at whether Anthropic's CLI is here and signed in. */
  async checkSignIn(): Promise<VoiceCallStatus> {
    if (this.signInState !== "signingIn") {
      this.signInState = (await signedInAnt()) ? "signedIn" : (await anthropicCli()) ? "signedOut" : "unavailable";
      this.tell(this.status());
    }
    return this.status();
  }

  /** Opens Anthropic's browser sign-in through its CLI, and reports how it ended. */
  async signIn(): Promise<VoiceCallStatus> {
    const cli = await anthropicCli();
    if (!cli || this.signInState === "signingIn") return this.checkSignIn();
    this.signInState = "signingIn";
    this.tell(this.status());
    await signIn(cli);
    this.signInState = "signedOut";
    return this.checkSignIn();
  }

  private get local(): boolean {
    return this.settings.answer === "local";
  }

  /** Whether the call speaks with a voice on this computer. */
  private get ownVoice(): boolean {
    return this.settings.speak === "local";
  }

  /** Whether the call hears with the model on this computer. */
  private get ownEars(): boolean {
    return this.settings.hear === "local";
  }

  /** The call's own hearing model, once whole on disk. */
  private callWhisper(): string | null {
    return languageModel(this.dataDir, VOICE_CALL_WHISPER);
  }

  retry(): VoiceCallStatus {
    if (this.settings.enabled && this.state === "failed" && !this.installing) void this.install();
    return this.status();
  }

  /** Turns the call off and deletes what its install fetched. */
  remove(): VoiceCallStatus {
    this.configure({ enabled: false });
    removeInstall(this.dataDir);
    this.diskBytes = 0;
    this.tell(this.status());
    return this.status();
  }

  private progress(step: VoiceCallStep) {
    this.step = step;
    this.received = 0;
    this.total = 0;
    this.tell(this.status());
    return (received: number, total: number) => {
      this.received = received;
      this.total = total;
      // A few times a second is all a progress bar shows.
      if (Date.now() - this.told < 200 && received !== total) return;
      this.told = Date.now();
      this.tell(this.status());
    };
  }

  /** The chosen voice: a Piper one when that is what was picked, else a Kokoro one. */
  private wantedVoice(): { engine: "piper" | "kokoro"; id: string } {
    const id = this.settings.voice;
    return id && piperVoice(id) ? { engine: "piper", id } : { engine: "kokoro", id: id || KOKORO_DEFAULT_VOICE };
  }

  /** What the agent speaks with, once the chosen voice is on disk. */
  private voiceOnDisk(): { engine: "piper" | "kokoro"; model: string; voice: string } | null {
    const wanted = this.wantedVoice();
    if (wanted.engine === "piper") {
      const model = piperOnDisk(this.dataDir).get(wanted.id);
      return model ? { engine: "piper", model, voice: "" } : null;
    }
    const model = kokoroModel(this.dataDir);
    const voice = kokoroOnDisk(this.dataDir).get(wanted.id);
    return model && voice ? { engine: "kokoro", model, voice } : null;
  }

  private async installSpeech(signal: AbortSignal, progress: (received: number, total: number) => void): Promise<void> {
    await this.speechReady;
    const key = "voice-call-speech";
    signal.addEventListener("abort", () => cancelDownload(key), { once: true });
    const told = (received: number, total: number | null) => progress(received, total ?? 0);
    if (!whisperModel(this.dataDir)) {
      await downloadFiles(key, [{ url: WHISPER_MODEL.url, dest: join(whisperModelsDir(this.dataDir), WHISPER_MODEL.fileName), bytes: WHISPER_MODEL.bytes, reportProgress: true }], told);
    }
    if (this.ownEars) await installLanguageModel(this.dataDir, VOICE_CALL_WHISPER, signal, progress);
    if (!this.ownVoice || this.voiceOnDisk()) return;
    const wanted = this.wantedVoice();
    if (wanted.engine === "kokoro") {
      const files = [];
      if (!kokoroModel(this.dataDir)) files.push({ url: KOKORO_MODEL.url, dest: join(kokoroDataDir(this.dataDir), KOKORO_MODEL.fileName), bytes: KOKORO_MODEL.bytes, reportProgress: true });
      if (!kokoroOnDisk(this.dataDir).has(wanted.id)) {
        files.push({ url: kokoroVoiceUrl(wanted.id), dest: join(kokoroVoicesDir(this.dataDir), `${wanted.id}.bin`), bytes: kokoroVoice(wanted.id)!.bytes, reportProgress: false });
      }
      await downloadFiles(key, files, told);
      return;
    }
    const voice = piperVoice(wanted.id)!;
    const urls = piperVoiceUrls(voice);
    const dest = join(piperVoicesDir(this.dataDir), `${voice.id}.onnx`);
    await downloadFiles(
      key,
      [
        { url: urls.json, dest: `${dest}.json`, bytes: voice.jsonBytes, reportProgress: false },
        { url: urls.onnx, dest, bytes: voice.onnxBytes, reportProgress: true },
      ],
      told,
    );
  }

  /** Installs run one after another: one that was replaced finishes clearing its half-fetched files before the next makes its own. */
  private installs: Promise<void> = Promise.resolve();

  /** Fetches whatever is missing, a step at a time; each step is skipped when its part is already whole. */
  private install(): Promise<void> {
    // Nothing to fetch: ready at once, so whoever asked is never answered "installing" after the install has ended.
    if (this.installed()) {
      this.set("ready");
      return this.installs;
    }
    const abort = new AbortController();
    this.installing = abort;
    this.step = undefined;
    this.set("installing");
    this.installs = this.installs.then(() => (abort.signal.aborted ? undefined : this.runInstall(abort)));
    return this.installs;
  }

  private async runInstall(abort: AbortController): Promise<void> {
    const { signal } = abort;
    try {
      if (!livekitServer(this.dataDir)) await installLivekit(this.dataDir, signal, this.progress("server"));
      if (this.local && !llamaServer(this.dataDir)) await installLlama(this.dataDir, signal, this.progress("runtime"));
      if (!agentNode(this.dataDir)) await installNode(this.dataDir, signal, this.progress("agent"));
      if (!agentInstalled(this.dataDir)) await installAgent(this.dataDir, signal, this.progress("agent"));
      const model = voiceCallModel(this.settings.model);
      if (this.local && !languageModel(this.dataDir, model)) await installLanguageModel(this.dataDir, model, signal, this.progress("model"));
      if (!whisperModel(this.dataDir) || (this.ownEars && !this.callWhisper()) || (this.ownVoice && !this.voiceOnDisk())) await this.installSpeech(signal, this.progress("speech"));
      if (signal.aborted) return;
      this.installing = null;
      this.diskBytes = installedBytes(this.dataDir);
      this.set("ready");
    } catch (e) {
      // Turned off, or changed, part way: whoever did that set the state.
      if (signal.aborted) return;
      this.installing = null;
      this.diskBytes = installedBytes(this.dataDir);
      this.set("failed", words(e));
    }
  }

  /** This computer's LiveKit key, made once and readable by this account only. */
  private key(): [string, string] {
    const file = join(voiceDir(this.dataDir), "livekit-keys.yaml");
    if (!existsSync(file)) {
      mkdirSync(voiceDir(this.dataDir), { recursive: true });
      writeFileSync(file, `cs${randomBytes(6).toString("hex")}: ${randomBytes(32).toString("hex")}\n`, { mode: 0o600 });
    }
    if (process.platform !== "win32") chmodSync(file, 0o600);
    const [apiKey, apiSecret] = readFileSync(file, "utf8").trim().split(/:\s*/);
    if (!apiKey || !apiSecret) throw new Error(`${file} holds no key.`);
    return [apiKey, apiSecret];
  }

  /**
   * A voice stack somebody runs by hand (`voice/dev.mjs`, which leaves its
   * address in `call.json` while it is up): a call goes to it, and nothing
   * is started here.
   */
  private async byHand(): Promise<string | null> {
    try {
      const { url } = JSON.parse(readFileSync(join(voiceDir(this.dataDir), "call.json"), "utf8")) as { url?: unknown };
      if (typeof url !== "string" || !loopback(url)) return null;
      return (await listening(Number(new URL(url).port || 80))) ? url : null;
    } catch {
      return null;
    }
  }

  private child(name: string, command: string, args: string[], env?: NodeJS.ProcessEnv, heard?: (text: string) => void): ChildProcess {
    // Turned off or changed while the start was waiting on something: a server started now would have nobody to stop it.
    if (this.state !== "starting") throw new Error(this.error ?? "The voice call was turned off.");
    // A group of its own off Windows, so stopping it takes the processes it started too (the agent's job processes).
    const child = spawn(command, args, { stdio: ["ignore", "pipe", "pipe"], env: env ?? process.env, windowsHide: true, detached: process.platform !== "win32" });
    this.children.push(child);
    this.started.push({ pid: child.pid ?? 0, name: command });
    this.keepStarted();
    // Whole lines only: a line cut across two chunks would slip its second half past the filter.
    const lines = (told: (line: string) => void) => {
      let rest = "";
      return (chunk: Buffer) => {
        const parts = (rest + chunk.toString()).split("\n");
        rest = parts.pop() ?? "";
        for (const line of parts) told(line);
      };
    };
    const note = (line: string) => {
      heard?.(line);
      // What was said on the call never reaches the log: the agent's routine lines carry it, so only its warnings and
      // the latency lines are kept, and the hearing server prints what it heard, so only its failures are.
      if (name === "agent" && (/"level":(10|20|30)\b/.test(line) || line.includes('"lk.pii.'))) return;
      if (name === "whisper" && !/error|fail|cannot|unable/i.test(line)) return;
      if (line.trim()) this.log?.write(`[${name}] ${line}\n`);
    };
    child.stdout?.on("data", lines(note));
    child.stderr?.on("data", lines(note));
    const ended = (why: string) => {
      if (!this.children.includes(child)) return;
      // One part gone, the call cannot go on: the rest stop with it.
      this.stop();
      this.set("failed", why);
    };
    child.on("error", (e) => ended(`${name} would not start: ${e.message}`));
    child.on("exit", (code) => ended(`${name} stopped (${code ?? "killed"}).`));
    return child;
  }

  private async until(ready: () => Promise<boolean>, name: string): Promise<void> {
    const deadline = Date.now() + START_MS;
    while (Date.now() < deadline) {
      if (this.state !== "starting") throw new Error(this.error ?? `${name} stopped.`);
      if (await ready()) return;
      await pause(150);
    }
    throw new Error(`${name} did not start.`);
  }

  private async start(): Promise<void> {
    const { port } = this.settings;
    const dir = voiceDir(this.dataDir);
    const livekit = livekitServer(this.dataDir);
    const llama = llamaServer(this.dataDir);
    const model = languageModel(this.dataDir, voiceCallModel(this.settings.model));
    const whisperDir = whisperBinDir();
    const speech = this.ownEars ? this.callWhisper() : null;
    const sidecar = kokoroSidecar();
    const voice = this.ownVoice ? this.voiceOnDisk() : null;
    const eleven = this.ownVoice && this.ownEars ? null : this.elevenKey.get();
    const node = agentNode(this.dataDir);
    // A saved key comes first; without one, the sign-in Anthropic's CLI holds.
    const claude = this.local ? null : this.claudeKey.get();
    const ant = this.local || claude ? null : await signedInAnt();
    if (!this.local && !claude && !ant) throw new Error("Sign in to Claude or add an API key in Settings > Voice first.");
    if (!(this.ownVoice && this.ownEars) && !eleven) throw new Error("Add an ElevenLabs API key in Settings > Voice first.");
    if (!livekit || !node || (this.ownEars && !speech) || (this.ownVoice && !voice) || !agentInstalled(this.dataDir) || (this.local && (!llama || !model))) throw new Error("Part of the voice call's install is missing.");
    if (!whisperDir || (this.ownVoice && !sidecar)) throw new Error("This build carries no speech runtime.");
    endStrays(this.pidFile);
    if (await listening(port)) {
      // A stray just stopped lets go of the port a moment later.
      await pause(400);
    }
    if (await listening(port)) throw new Error(`Another program is using port ${port}.`);
    const [apiKey, apiSecret] = this.key();
    mkdirSync(dir, { recursive: true });
    this.log?.end();
    this.log = createWriteStream(join(dir, "call.log"));
    // Loopback only: the server answers this computer and nothing else. Its media goes over the one UDP port, on the
    // loopback address alone, and the TCP fallback, which listens on every interface, is off.
    const config = join(dir, "livekit.yaml");
    writeFileSync(config, [`port: ${port}`, "bind_addresses:", "  - 127.0.0.1", "rtc:", "  tcp_port: 0", `  udp_port: ${port + 2}`, "  use_external_ip: false", "  enable_loopback_candidate: true", "  ips:", "    includes:", "      - 127.0.0.1/32", "logging:", "  level: warn", ""].join("\n"));
    const [llamaPort, whisperPort, agentPort] = [await freePort(), await freePort(), await freePort()];

    this.child("livekit", livekit, ["--config", config, "--key-file", join(dir, "livekit-keys.yaml")]);
    // Thinking off: a reply starts at once. Every layer on the GPU where there is one.
    if (llama && model && this.local) this.child("llama", llama, ["-m", model, "--host", "127.0.0.1", "--port", String(llamaPort), "--jinja", "-c", "4096", "-ngl", "99", "--reasoning", "off"]);
    // A beam of five hears names and unusual words better for about a tenth of a second; no temperature fallback, which a call cannot wait for.
    if (speech) this.child("whisper", join(whisperDir, exe("whisper-server")), ["-m", speech, "--host", "127.0.0.1", "--port", String(whisperPort), "-l", "en", "-nt", "-bs", "5", "-nf"]);
    await this.until(() => listening(port), "The LiveKit server");
    if (speech) await this.until(() => listening(whisperPort), "Speech to text");
    if (this.local) {
      await this.until(
        () =>
          fetch(`http://127.0.0.1:${llamaPort}/health`).then(
            (r) => r.ok,
            () => false,
          ),
        "The language model",
      );
    }

    const agent = placeAgent(this.dataDir);
    let registered = false;
    this.child(
      "agent",
      node,
      [agent.script, "start"],
      {
        ...process.env,
        LIVEKIT_URL: `ws://127.0.0.1:${port}`,
        LIVEKIT_API_KEY: apiKey,
        LIVEKIT_API_SECRET: apiSecret,
        // The key goes to the agent alone, in its environment: never a file, an argument or the log.
        ...(claude || ant
          ? { VOICE_LLM_PROVIDER: "claude", ...(claude ? { VOICE_LLM_KEY: claude } : { VOICE_LLM_ANT: ant! }), VOICE_LLM_MODEL: this.settings.claudeModel }
          : { VOICE_LLM_PROVIDER: "local", VOICE_LLM_URL: `http://127.0.0.1:${llamaPort}/v1`, VOICE_LLM_MODEL: voiceCallModel(this.settings.model).id }),
        ...(speech ? { VOICE_STT_PROVIDER: "local", VOICE_STT_URL: `http://127.0.0.1:${whisperPort}/inference` } : { VOICE_STT_PROVIDER: "elevenlabs", VOICE_STT_KEY: eleven! }),
        // The ElevenLabs key travels as the Claude one does: in the agent's environment only.
        ...(voice && sidecar
          ? { VOICE_TTS_PROVIDER: "sidecar", VOICE_TTS_BIN: sidecar, VOICE_TTS_ENGINE: voice.engine, VOICE_TTS_MODEL: voice.model, VOICE_TTS_VOICE: voice.voice }
          : { VOICE_TTS_PROVIDER: "elevenlabs", VOICE_TTS_KEY: eleven!, VOICE_TTS_VOICE: this.settings.elevenVoice, VOICE_TTS_DELIVERY: this.settings.elevenDelivery }),
        VOICE_PROMPTS_DIR: agent.prompts,
        VOICE_AGENT_PORT: String(agentPort),
      },
      (text) => {
        if (text.includes("registered worker")) registered = true;
      },
    );
    // A room made before the agent has registered gets no agent.
    await this.until(async () => registered, "The voice agent");
  }

  /** What is running, by process id and program, kept on disk so the next run can stop what this one could not. */
  private started: Stray[] = [];

  private get pidFile() {
    return join(voiceDir(this.dataDir), "call.pids");
  }

  private keepStarted(): void {
    try {
      if (this.started.length === 0) rmSync(this.pidFile, { force: true });
      else writeFileSync(this.pidFile, JSON.stringify(this.started));
    } catch {
      // Unwritable: a crash would leave its servers, as before.
    }
  }

  private stop(): void {
    if (this.idle) clearTimeout(this.idle);
    this.idle = null;
    const children = this.children;
    this.children = [];
    for (const child of children) end(child);
    this.started = [];
    this.keepStarted();
    this.calls = 0;
    this.keysMoved = false;
  }

  /** Stops the servers with nobody on a call; the next one starts them again. */
  private rest(): void {
    this.stop();
    this.set("ready");
  }

  /** Starts the servers when they are not up, and answers once a call can connect. */
  private up(): Promise<void> {
    if (this.state === "running") return Promise.resolve();
    this.starting ??= (async () => {
      this.set("starting");
      try {
        await this.start();
        this.set("running");
      } catch (e) {
        const why = this.error ?? words(e);
        // Turned off or changed while it was starting: whoever did that set the state, and it is left as they set it.
        if (this.state === "starting") {
          this.stop();
          this.set("failed", why);
        }
        throw new Error(why);
      } finally {
        this.starting = null;
      }
    })();
    return this.starting;
  }

  /** A new room and its token, starting the servers first when they are down. */
  async join(): Promise<VoiceCallJoin> {
    if (!this.settings.enabled) return { state: "notSetUp" };
    try {
      const [apiKey, apiSecret] = this.key();
      let url = await this.byHand();
      if (!url) {
        if (this.state === "installing") return { state: "installing" };
        // A failed start is tried again by the next call; a failed install by Settings' Retry.
        if (this.state === "off" || (this.state === "failed" && !this.installed())) return { state: "failed", message: this.error ?? "" };
        await this.up();
        url = `ws://127.0.0.1:${this.settings.port}`;
        this.calls += 1;
        if (this.idle) clearTimeout(this.idle);
        this.idle = null;
      }
      // A room of its own each call, so the agent is sent to every one.
      return { state: "ready", url, token: roomToken(apiKey, apiSecret, `cs-call-${crypto.randomUUID()}`, "operator") };
    } catch (e) {
      return { state: "failed", message: words(e) };
    }
  }

  private installed(): boolean {
    const brain = !this.local || (llamaServer(this.dataDir) && languageModel(this.dataDir, voiceCallModel(this.settings.model)));
    return Boolean(livekitServer(this.dataDir) && brain && agentNode(this.dataDir) && agentInstalled(this.dataDir) && whisperModel(this.dataDir) && (!this.ownEars || this.callWhisper()) && (!this.ownVoice || this.voiceOnDisk()));
  }

  /** A call ended: with none left, the servers stop after a while, and their memory comes back. */
  leave(): void {
    this.calls = Math.max(0, this.calls - 1);
    if (this.calls > 0 || this.state !== "running") return;
    if (this.keysMoved) return this.rest();
    if (this.idle) return;
    this.idle = setTimeout(() => {
      this.idle = null;
      if (this.calls === 0 && this.state === "running") this.rest();
    }, IDLE_MS);
  }

  dispose(): void {
    this.installing?.abort();
    // A start under way ends here too.
    this.state = "off";
    this.stop();
    this.log?.end();
  }
}
