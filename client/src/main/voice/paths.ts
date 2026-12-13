// Where read-aloud and dictation find their runtimes and keep their models.
// Models live under the data root
// (`kokoro-tts/`, `piper-tts/`, `whisper/`); the runtimes ship in the app's resources, or
// in a checkout sit where the repo's build scripts put them.
import { appendFileSync, chmodSync, existsSync, linkSync, mkdirSync, readdirSync, renameSync, rmSync, statSync } from "node:fs";
import { copyFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, normalize } from "node:path";

import { app } from "electron";

import * as Engine from "../../engine/engine.ts";
import { kokoroVoice, KOKORO_MODEL, WHISPER_MODEL } from "../../shared/kokoroVoices.ts";
import { piperVoice } from "../../shared/piperVoices.ts";
import { RELEASE_CHANNELS } from "../../shared/release_channels.ts";
import { dataDirFor } from "../release_channel.ts";
import { whisperSearchDirs } from "./whisperDirs.ts";

/**
 * The read-aloud diagnostics log, beside Settings > Diagnostics' own: in this
 * user's data folder, never a shared temp folder where another account could
 * have put a link of that name first.
 */
export const TTS_LOG = join(dataDirFor(), "diagnostics", "tts.log");

/** Past this the log starts again, keeping the last as `tts.1.log`. */
const TTS_LOG_MAX = 1024 * 1024;

/** Logs a read-aloud diagnostic. Never throws. */
export function ttsLog(message: string): void {
  console.log(`[tts] ${message}`);
  try {
    mkdirSync(dirname(TTS_LOG), { recursive: true });
    if (existsSync(TTS_LOG) && statSync(TTS_LOG).size > TTS_LOG_MAX) renameSync(TTS_LOG, join(dirname(TTS_LOG), "tts.1.log"));
    appendFileSync(TTS_LOG, `${new Date().toISOString()} [tts] ${message}\n`);
  } catch {
    // A logging failure must not break read-aloud.
  }
}

const exe = (name: string) => (process.platform === "win32" ? `${name}.exe` : name);

/** The checkout this app runs from, when it does: the dir holding `rust/` and `client/`. */
function repoRoots(): string[] {
  const roots = new Set<string>();
  for (const start of [process.cwd(), app.getAppPath()]) {
    let dir = start;
    for (let i = 0; i < 8; i++) {
      if (existsSync(join(dir, "rust")) && existsSync(join(dir, "client"))) {
        roots.add(dir);
        break;
      }
      const parent = dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
  }
  return [...roots];
}

/** The packaged app's own resources; none in a checkout. */
const resources = () => (app.isPackaged ? [process.resourcesPath] : []);

/** The resources, then the checkout's build outputs. */
function kokoroDirs(): string[] {
  const dirs = resources().map((r) => join(r, "kokoro"));
  for (const root of repoRoots()) {
    dirs.push(join(root, "assets", "kokoro"));
    for (const profile of ["dev-release", "release", "debug"]) dirs.push(join(root, "rust", "kokoro-synth", "target", profile));
  }
  return [...new Set(dirs.map((d) => normalize(d)))];
}

/** Restores the executable bit, which an archive can drop. */
function usable(path: string): string {
  if (process.platform === "win32") return path;
  try {
    const mode = statSync(path).mode;
    if ((mode & 0o111) === 0) chmodSync(path, mode | 0o755);
  } catch {
    // The start reports it.
  }
  return path;
}

/** `KOKORO_SYNTH_PATH` (a binary or its dir), then the probe dirs. */
export function kokoroSidecar(): string | null {
  const env = process.env.KOKORO_SYNTH_PATH?.trim();
  if (env) {
    if (existsSync(env) && statSync(env).isFile()) return usable(env);
    const inDir = join(env, exe("kokoro-synth"));
    if (existsSync(inDir)) return usable(inDir);
  }
  for (const dir of kokoroDirs()) {
    const candidate = join(dir, exe("kokoro-synth"));
    if (existsSync(candidate)) return usable(candidate);
  }
  return null;
}

/**
 * Dictation's Apple Speech helper (macOS only): `APPLE_SPEECH_PATH`, the
 * packaged app's `Resources/apple-speech/`, then a checkout's
 * `assets/apple-speech/` (tool/build_apple_speech.sh).
 */
export function appleSpeechHelper(): string | null {
  if (process.platform !== "darwin") return null;
  const env = process.env.APPLE_SPEECH_PATH?.trim();
  const candidates = [
    ...(env ? [env] : []),
    ...resources().map((r) => join(r, "apple-speech", "apple-speech")),
    ...repoRoots().map((root) => join(root, "assets", "apple-speech", "apple-speech")),
  ];
  const found = candidates.find((path) => existsSync(path) && statSync(path).isFile());
  return found ? usable(found) : null;
}

/** Every place the sidecar was looked for, for the log when it is missing. */
export function kokoroNotFound(): string {
  const env = process.env.KOKORO_SYNTH_PATH?.trim();
  const probed = [env ? `$KOKORO_SYNTH_PATH=${env}` : "$KOKORO_SYNTH_PATH (unset)", ...kokoroDirs()];
  return `kokoro-synth sidecar not found - Kokoro and Piper voices unavailable (read-aloud falls back to the OS voice, or reports itself unavailable where the platform has none). The sidecar is built from rust/kokoro-synth by tool/build_kokoro_synth.sh. Probed in order:\n${probed.map((d) => `  - ${d}`).join("\n")}`;
}

export const kokoroDataDir = (dataDir: string) => join(dataDir, "kokoro-tts");
export const kokoroVoicesDir = (dataDir: string) => join(kokoroDataDir(dataDir), "voices");

/** `KOKORO_MODEL`, the downloaded model, then one beside the sidecar. */
export function kokoroModel(dataDir: string): string | null {
  const env = process.env.KOKORO_MODEL?.trim();
  if (env && existsSync(env)) return env;
  const inData = join(kokoroDataDir(dataDir), KOKORO_MODEL.fileName);
  if (existsSync(inData)) return inData;
  for (const dir of kokoroDirs()) {
    const candidate = join(dir, KOKORO_MODEL.fileName);
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

/** The catalog voices whose `.bin` is on disk, by id. */
export function kokoroOnDisk(dataDir: string): Map<string, string> {
  const out = new Map<string, string>();
  const dir = kokoroVoicesDir(dataDir);
  try {
    for (const name of readdirSync(dir)) {
      if (!name.toLowerCase().endsWith(".bin")) continue;
      const id = name.slice(0, -4);
      if (kokoroVoice(id)) out.set(id, join(dir, name));
    }
  } catch {
    // No voices yet.
  }
  return out;
}

export const piperVoicesDir = (dataDir: string) => join(dataDir, "piper-tts", "voices");

/** The catalog Piper voices whose model and config are both on disk, by id, as their `.onnx` path. */
export function piperOnDisk(dataDir: string): Map<string, string> {
  const out = new Map<string, string>();
  const dir = piperVoicesDir(dataDir);
  try {
    const names = new Set(readdirSync(dir));
    for (const name of names) {
      if (!name.endsWith(".onnx") || !names.has(`${name}.json`)) continue;
      const id = name.slice(0, -5);
      if (piperVoice(id)) out.set(id, join(dir, name));
    }
  } catch {
    // No voices yet.
  }
  return out;
}

/** Every dir whisperBinDir tries, in order (`whisperDirs.ts`). */
export const whisperDirs = () =>
  whisperSearchDirs({ platform: process.platform, arch: process.arch, packaged: app.isPackaged, resourcesPath: process.resourcesPath, repoRoots: repoRoots(), home: homedir() });

let loggedBinDir: string | null | undefined;

/** The dir holding whisper-cli and whisper-server, or null. */
export function whisperBinDir(): string | null {
  const dirs = whisperDirs();
  const found = dirs.find((dir) => existsSync(join(dir, exe("whisper-cli"))) && existsSync(join(dir, exe("whisper-server")))) ?? null;
  if (found !== loggedBinDir) {
    loggedBinDir = found;
    if (found) console.log(`[dictation] whisper runtime: ${found}`);
    else console.warn(`[dictation] whisper runtime not found. Probed in order:\n${dirs.map((d) => `  - ${d}`).join("\n")}`);
  }
  if (found) for (const name of ["whisper-cli", "whisper-server"]) usable(join(found, exe(name)));
  return found;
}

export const whisperModelsDir = (dataDir: string) => join(dataDir, "whisper");

/**
 * A dev run keeps its own data root, so the model the installed app (or a
 * plain dev run) already downloaded is linked in, or copied where a link
 * will not take, rather than fetched again. Packaged builds never do this.
 */
export async function adoptDevWhisperModel(dataDir: string): Promise<void> {
  if (app.isPackaged || whisperModel(dataDir)) return;
  const env = { ...process.env };
  delete env.COMMANDSLATE_DATA_DIR;
  const root = Engine.defaultDataDir(env);
  const roots = [root, ...Object.keys(RELEASE_CHANNELS).map((channel) => join(dirname(root), `commandslate-${channel}`))];
  const source = roots.map((r) => whisperModel(r)).find((p): p is string => p !== null && normalize(p) !== normalize(join(whisperModelsDir(dataDir), WHISPER_MODEL.fileName)));
  if (!source) return;
  const dest = join(whisperModelsDir(dataDir), WHISPER_MODEL.fileName);
  try {
    mkdirSync(whisperModelsDir(dataDir), { recursive: true });
    rmSync(dest, { force: true });
    try {
      linkSync(source, dest);
    } catch {
      // Another disk: a copy, under a temporary name so a cut-off copy is never taken for the model.
      await copyFile(source, `${dest}.part`);
      renameSync(`${dest}.part`, dest);
    }
    console.log(`[dictation] reused the speech model from ${source}`);
  } catch (e) {
    console.warn(`[dictation] could not reuse the speech model from ${source}: ${String(e)}`);
  }
}

/** The model, when it is whole. */
export function whisperModel(dataDir: string): string | null {
  const path = join(whisperModelsDir(dataDir), WHISPER_MODEL.fileName);
  try {
    return statSync(path).size === WHISPER_MODEL.bytes ? path : null;
  } catch {
    return null;
  }
}
