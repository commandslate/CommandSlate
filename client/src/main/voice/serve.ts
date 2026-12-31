// The main process's half of voice: the TTS sidecar (Kokoro and Piper
// voices), whisper.cpp and the Apple Speech helper run here, since the window
// cannot start a process, and the window plays the PCM and records the
// microphone. The models live under the data root. Also CommandVoice's stop-speaking flag.
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, watch } from "node:fs";
import { delimiter, join } from "node:path";

import { app, BrowserWindow, safeStorage, shell, systemPreferences } from "electron";

import { handle, on, tell } from "../handlers.ts";

import { CHANNEL, type BridgeEvent, type DictationOptions, type ReadAloudEngine, type VoiceCallJoin, type VoiceDownload, type VoiceProbe, type VoiceSynth } from "../../shared/bridge.ts";
import { VOICE_CALL_UNAVAILABLE, type VoiceCallSettings } from "../../shared/voiceCall.ts";
import { kokoroVoice, kokoroVoiceIsBritish, kokoroVoiceUrl, KOKORO_DEFAULT_VOICE, KOKORO_MODEL, KOKORO_PREFIX, KOKORO_SAMPLE_RATE, WHISPER_MODEL } from "../../shared/kokoroVoices.ts";
import { piperVoice, piperVoiceUrls, PIPER_DEFAULT_VOICE, PIPER_PREFIX } from "../../shared/piperVoices.ts";
import { appleSpeechStatus, appleSpeechTranscribe } from "./appleSpeech.ts";
import { electronTokenVault } from "../environmentsStore.ts";
import { callKey } from "./callKey.ts";
import { VoiceCallService } from "./callService.ts";
import { cancelDownload, downloadFiles, type DownloadFile } from "./downloads.ts";
import {
  adoptDevWhisperModel,
  kokoroDataDir,
  kokoroModel,
  kokoroNotFound,
  kokoroOnDisk,
  kokoroSidecar,
  kokoroVoicesDir,
  piperOnDisk,
  piperVoicesDir,
  TTS_LOG,
  ttsLog,
  whisperBinDir,
  whisperModel,
  whisperModelsDir,
} from "./paths.ts";
import { SynthEngine } from "./synth.ts";
import { WhisperService } from "./whisper.ts";

/** A stop flag older than this at startup is a leftover: consumed without stopping anything. */
const STOP_FLAG_STALE_MS = 10_000;

const tellAll = (event: BridgeEvent) => {
  for (const window of BrowserWindow.getAllWindows()) if (!window.webContents.isDestroyed()) window.webContents.send(CHANNEL.event, event);
};

export function serveVoice(dataDir: string): void {
  const kokoro = new SynthEngine("kokoro");
  const piper = new SynthEngine("piper");
  const whisper = new WhisperService(dataDir, (count) => tellAll({ type: "whisperLoading", count }));
  let toldMissing = false;
  // A dev run's data root borrows the speech model already on this machine.
  const adopted = adoptDevWhisperModel(dataDir);

  handle(CHANNEL.voiceProbe, async (): Promise<VoiceProbe> => {
    await adopted;
    const sidecar = kokoroSidecar();
    if (!sidecar && !toldMissing) {
      toldMissing = true;
      ttsLog(kokoroNotFound());
    }
    const model = kokoroModel(dataDir) !== null;
    const onDisk = [...kokoroOnDisk(dataDir).keys()].sort();
    const piperVoices = [...piperOnDisk(dataDir).keys()].sort();
    return {
      kokoro: { sidecar: sidecar !== null, model, onDisk, ready: sidecar !== null && model && onDisk.length > 0 && kokoro.available, failed: kokoro.failed },
      piper: { sidecar: sidecar !== null, onDisk: piperVoices, ready: sidecar !== null && piperVoices.length > 0 && piper.available, failed: piper.failed },
      whisper: { runtime: whisperBinDir() !== null, model: whisperModel(dataDir) !== null, packaged: app.isPackaged },
      apple: await appleSpeechStatus(),
      logPath: TTS_LOG,
    };
  });

  handle(CHANNEL.voiceSynth, async (_, text: string, engine: ReadAloudEngine, voiceId: string, speed: number): Promise<VoiceSynth> => {
    if (!text.trim()) return { state: "spoken", pcm: new Uint8Array(), sampleRate: KOKORO_SAMPLE_RATE };
    const exe = kokoroSidecar();
    if (!exe) return { state: "failed" };
    const pace = Math.min(1.6, Math.max(0.5, speed)).toFixed(2);
    // Only one engine stays warm: each holds its model in memory.
    if (engine === "piper") {
      kokoro.release();
      const voices = piperOnDisk(dataDir);
      if (voices.size === 0) return { state: "failed" };
      const id = pick(voices, voiceId, PIPER_PREFIX, PIPER_DEFAULT_VOICE);
      return piper.speak(text, { exe, voice: id, args: ["--piper", "--model", voices.get(id)!, "--speed", pace] });
    }
    piper.release();
    const model = kokoroModel(dataDir);
    const voices = kokoroOnDisk(dataDir);
    if (!model || voices.size === 0) return { state: "failed" };
    const id = pick(voices, voiceId, KOKORO_PREFIX, KOKORO_DEFAULT_VOICE);
    const args = ["--model", model, "--voice", voices.get(id)!, "--speed", pace];
    if (kokoroVoiceIsBritish(id)) args.push("--gb");
    return kokoro.speak(text, { exe, voice: id, args });
  });

  on(CHANNEL.voiceInterrupt, () => {
    kokoro.interrupt();
    piper.interrupt();
  });

  handle(CHANNEL.voiceDownload, async (caller, key: string, what: VoiceDownload): Promise<string | null> => {
    let files: DownloadFile[];
    if (what.kind === "whisper") {
      await adopted;
      if (whisperModel(dataDir)) return null;
      files = [{ url: WHISPER_MODEL.url, dest: join(whisperModelsDir(dataDir), WHISPER_MODEL.fileName), bytes: WHISPER_MODEL.bytes, reportProgress: true }];
    } else if (what.kind === "piper") {
      const voice = piperVoice(what.voiceId);
      if (!voice) return `Unknown voice ${what.voiceId}.`;
      const urls = piperVoiceUrls(voice);
      const dest = join(piperVoicesDir(dataDir), `${voice.id}.onnx`);
      // The config lands with the model or not at all, so a half voice is never on disk.
      files = [
        { url: urls.json, dest: `${dest}.json`, bytes: voice.jsonBytes, reportProgress: false },
        { url: urls.onnx, dest, bytes: voice.onnxBytes, reportProgress: true },
      ];
    } else {
      const voice = kokoroVoice(what.voiceId);
      if (!voice) return `Unknown voice ${what.voiceId}.`;
      const modelPath = join(kokoroDataDir(dataDir), KOKORO_MODEL.fileName);
      const needModel = !existsSync(modelPath);
      files = [
        ...(needModel ? [{ url: KOKORO_MODEL.url, dest: modelPath, bytes: KOKORO_MODEL.bytes, reportProgress: true }] : []),
        { url: kokoroVoiceUrl(voice.id), dest: join(kokoroVoicesDir(dataDir), `${voice.id}.bin`), bytes: voice.bytes, reportProgress: !needModel },
      ];
    }
    try {
      await downloadFiles(key, files, (received, total) => tell(caller, { type: "voiceDownload", key, received, total }));
      return null;
    } catch (e) {
      return e instanceof Error ? e.message : String(e);
    }
  });

  on(CHANNEL.voiceCancelDownload, (_, key: string) => cancelDownload(key));

  handle(CHANNEL.whisperWarm, (_, options: DictationOptions) => whisper.warm(options).catch(() => false));

  handle(CHANNEL.whisperTranscribe, async (_, wav: Uint8Array, options: DictationOptions) => {
    try {
      return { text: await whisper.transcribe(wav, options) };
    } catch (e) {
      return { error: e instanceof Error ? e.message : String(e) };
    }
  });

  handle(CHANNEL.appleSpeechTranscribe, async (_, wav: Uint8Array) => {
    try {
      return { text: await appleSpeechTranscribe(wav) };
    } catch (e) {
      return { error: e instanceof Error ? e.message : String(e) };
    }
  });

  on(CHANNEL.ttsLog, (_, message: string) => ttsLog(message));

  // Only macOS gates the microphone behind a system prompt the app must ask for.
  handle(CHANNEL.micAccess, async () => {
    if (process.platform !== "darwin") return true;
    const status = systemPreferences.getMediaAccessStatus("microphone");
    if (status === "granted") return true;
    if (status !== "not-determined") return false;
    return systemPreferences.askForMediaAccess("microphone");
  });

  // The call is the app window's: the gateway's policy answers a browser tab before it gets here.
  const call = new VoiceCallService(dataDir, adopted, (status) => tellAll({ type: "voiceCall", status }), callKey(join(dataDir, "voice", "claude-key"), electronTokenVault(safeStorage)), callKey(join(dataDir, "voice", "elevenlabs-key"), electronTokenVault(safeStorage)));
  // The calls each window has up. A window that closes, reloads or crashes cannot say it left, so its calls are left for it,
  // and the servers stop when nobody is on one.
  const inCall = new Map<number, number>();
  const watched = new Set<number>();
  const leftBy = (id: number) => {
    const calls = inCall.get(id) ?? 0;
    inCall.delete(id);
    for (let i = 0; i < calls; i++) call.leave();
  };
  handle(CHANNEL.voiceCallJoin, async (caller): Promise<VoiceCallJoin> => {
    if (caller.kind !== "window") return { state: "notSetUp" };
    const joined = await call.join();
    if (joined.state !== "ready") return joined;
    const { sender } = caller;
    if (sender.isDestroyed()) {
      call.leave();
      return { state: "failed", message: "" };
    }
    const id = sender.id;
    if (!watched.has(id)) {
      watched.add(id);
      sender.once("destroyed", () => (watched.delete(id), leftBy(id)));
      sender.on("render-process-gone", () => leftBy(id));
      sender.on("did-start-navigation", (details) => {
        if (details.isMainFrame && !details.isSameDocument) leftBy(id);
      });
    }
    inCall.set(id, (inCall.get(id) ?? 0) + 1);
    return joined;
  });
  on(CHANNEL.voiceCallLeave, (caller) => {
    if (caller.kind !== "window") return;
    const id = caller.sender.id;
    const calls = inCall.get(id) ?? 0;
    // A leave with no call behind it (the window's were already left for it) is not counted twice.
    if (calls === 0) return;
    inCall.set(id, calls - 1);
    call.leave();
  });
  handle(CHANNEL.voiceCallStatus, (caller) => (caller.kind === "window" ? call.look() : VOICE_CALL_UNAVAILABLE));
  handle(CHANNEL.voiceCallConfigure, (caller, patch: Partial<VoiceCallSettings>) => (caller.kind === "window" ? call.configure(patch) : VOICE_CALL_UNAVAILABLE));
  handle(CHANNEL.voiceCallKey, (caller, key: string | null, service: unknown) => (caller.kind === "window" ? call.setKey(typeof key === "string" ? key : null, service === "elevenlabs" ? "elevenlabs" : "claude") : VOICE_CALL_UNAVAILABLE));
  handle(CHANNEL.voiceCallSignIn, (caller, start: boolean) => (caller.kind === "window" ? (start ? call.signIn() : call.checkSignIn()) : VOICE_CALL_UNAVAILABLE));
  handle(CHANNEL.voiceCallRetry, (caller) => (caller.kind === "window" ? call.retry() : VOICE_CALL_UNAVAILABLE));
  handle(CHANNEL.voiceCallRemove, (caller) => (caller.kind === "window" ? call.remove() : VOICE_CALL_UNAVAILABLE));

  handle(CHANNEL.openSoundSettings, (_, pane: "sound" | "privacy") => openSoundSettings(pane === "privacy" ? "privacy" : "sound"));

  watchStopFlag(join(dataDir, "voice"), () => {
    kokoro.interrupt();
    piper.interrupt();
    tellAll({ type: "stopSpeaking" });
  });

  // Neither the sidecar nor a warm server dies with the app on its own.
  app.on("will-quit", () => {
    kokoro.dispose();
    piper.dispose();
    whisper.dispose();
    call.dispose();
  });
}

/** The asked voice when installed, else the engine's default, else the first on disk. */
function pick(voices: Map<string, string>, voiceId: string, prefix: string, fallback: string): string {
  const asked = voiceId.startsWith(prefix) ? voiceId.slice(prefix.length) : voiceId;
  return voices.has(asked) ? asked : voices.has(fallback) ? fallback : [...voices.keys()].sort()[0]!;
}

/** Linux has no one settings app: GNOME's, KDE's, then the mixers most desktops carry. */
const LINUX_SOUND_SETTINGS: [string, string[]][] = [
  ["gnome-control-center", ["sound"]],
  ["systemsettings", ["kcm_pulseaudio"]],
  ["pavucontrol", ["--tab=4"]],
  ["pwvucontrol", []],
  ["cinnamon-settings", ["sound"]],
  ["mate-volume-control", []],
  ["xfce4-mixer", []],
];

const onPath = (name: string) => (process.env.PATH ?? "").split(delimiter).some((dir) => dir && existsSync(join(dir, name)));

/** The mic's popover's fix for a mic that will not open: the input settings, or the privacy pane that gates it. */
async function openSoundSettings(pane: "sound" | "privacy"): Promise<boolean> {
  if (process.env.CS_DESKTOP_DRIVE) {
    console.log(`OPEN-SOUND-SETTINGS ${pane}`);
    return true;
  }
  try {
    if (process.platform === "darwin") {
      await shell.openExternal(pane === "privacy" ? "x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone" : "x-apple.systempreferences:com.apple.preference.sound?input");
      return true;
    }
    if (process.platform === "win32") {
      await shell.openExternal(pane === "privacy" ? "ms-settings:privacy-microphone" : "ms-settings:sound");
      return true;
    }
    const found = LINUX_SOUND_SETTINGS.find(([cmd]) => onPath(cmd));
    if (!found) return false;
    const child = spawn(found[0], found[1], { detached: true, stdio: "ignore" });
    child.on("error", () => undefined);
    child.unref();
    return true;
  } catch {
    return false;
  }
}

/** `stop-speaking.flag` (`{"v": 1, "ts": ...}`) stops speech, then is deleted. */
function watchStopFlag(dir: string, stop: () => void): void {
  const flag = join(dir, "stop-speaking.flag");
  const consume = (atStartup: boolean) => {
    let content: string;
    try {
      content = readFileSync(flag, "utf8");
    } catch {
      return;
    }
    try {
      const signal = JSON.parse(content) as { v?: unknown; ts?: unknown };
      if (signal.v === 1) {
        const ts = typeof signal.ts === "string" ? Date.parse(signal.ts) : Number.NaN;
        // At startup only a fresh flag counts; one with no time cannot prove it is.
        if (!atStartup || (Number.isFinite(ts) && Date.now() - ts <= STOP_FLAG_STALE_MS)) stop();
      }
    } catch {
      // Not a flag this side reads.
    } finally {
      rmSync(flag, { force: true });
    }
  };
  try {
    mkdirSync(dir, { recursive: true });
  } catch {
    return;
  }
  consume(true);
  try {
    // Exact leaf, so the writer's temp file never triggers a consume.
    watch(dir, (_, name) => {
      if (name === "stop-speaking.flag") consume(false);
    });
  } catch {
    // Voice stop is best effort.
  }
}
