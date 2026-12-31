#!/usr/bin/env node
// Brings up the voice call's whole local stack with one command, from this
// folder: `node dev.mjs`. It starts the LiveKit server, whisper.cpp's server
// and the agent worker, checks Ollama has the model, and ends what it started
// when it ends. Every piece already listening is left alone and used.
//
// The models are the app's own: the whisper model and the voices Settings >
// Voice downloads into the data folder. See README.md for the variables.
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createConnection } from "node:net";
import { homedir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const repo = dirname(here);
const env = process.env;
const exe = (name) => (process.platform === "win32" ? `${name}.exe` : name);
const say = (text) => console.log(`[voice] ${text}`);
const stop = (text) => {
  console.error(`[voice] ${text}`);
  process.exit(1);
};

const [major, minor] = process.versions.node.split(".").map(Number);
if (major < 23 || (major === 23 && minor < 6)) stop(`Node ${process.versions.node} cannot run the worker's TypeScript. Use Node 23.6 or later.`);
if (!existsSync(join(here, "node_modules"))) stop("Run `npm ci` in voice/ first.");

/** The app's data folder, by the engine's own rule (client/src/engine/engine.ts). */
function defaultDataDir() {
  const home = env.HOME ?? env.USERPROFILE ?? homedir();
  if (process.platform === "win32") return join(env.APPDATA ?? join(home, "AppData", "Roaming"), "commandslate");
  if (process.platform === "darwin") return join(home, "Library", "Application Support", "commandslate");
  return join(env.XDG_DATA_HOME ?? join(home, ".local", "share"), "commandslate");
}
const dataDir = env.COMMANDSLATE_DATA_DIR || defaultDataDir();
// A scratch data folder borrows the models the installed app already downloaded.
const modelRoots = [...new Set([dataDir, defaultDataDir()])];

const onPath = (name) => (env.PATH ?? "").split(delimiter).some((dir) => dir && existsSync(join(dir, exe(name))));
const first = (paths) => paths.find((path) => path && existsSync(path));

/** An installed CommandSlate's resources, where a checkout has not built its own runtimes. */
function installed(sub) {
  const names = ["CommandSlate", "CommandSlate Nightly"];
  if (process.platform === "darwin") return ["/Applications", join(homedir(), "Applications")].flatMap((root) => names.map((name) => join(root, `${name}.app`, "Contents", "Resources", sub)));
  if (process.platform === "linux") return names.map((name) => join("/opt", name, "resources", sub));
  return [];
}

const listening = (port) =>
  new Promise((resolve) => {
    const socket = createConnection({ port, host: "127.0.0.1" });
    socket.once("connect", () => (socket.destroy(), resolve(true)));
    socket.once("error", () => resolve(false));
  });

async function waitFor(port, name) {
  for (let i = 0; i < 150; i++) {
    if (await listening(port)) return;
    await new Promise((r) => setTimeout(r, 200));
  }
  stop(`${name} did not start listening on ${port}.`);
}

const children = [];
function start(name, command, args, options = {}) {
  const child = spawn(command, args, { stdio: ["ignore", "inherit", "inherit"], ...options });
  children.push(child);
  child.on("error", (e) => stop(`${name} would not start: ${e.message}`));
  child.on("exit", (code) => {
    if (!ending) stop(`${name} exited (${code}).`);
  });
  return child;
}
let ending = false;
function end() {
  if (ending) return;
  ending = true;
  for (const child of children) child.kill();
  // The app calls this stack only while its address is there.
  if (callFile) rmSync(callFile, { force: true });
}
let callFile = null;
process.on("SIGINT", () => (end(), process.exit(0)));
process.on("SIGTERM", () => (end(), process.exit(0)));
process.on("exit", end);

// --- LiveKit: its key is made once, in the data folder, readable by this account only.
const url = env.LIVEKIT_URL || "ws://127.0.0.1:7880";
const port = Number(new URL(url).port || 7880);
const voiceDir = join(dataDir, "voice");
const keyFile = join(voiceDir, "livekit-keys.yaml");
if (!existsSync(keyFile)) {
  mkdirSync(voiceDir, { recursive: true });
  writeFileSync(keyFile, `cs${randomBytes(6).toString("hex")}: ${randomBytes(32).toString("hex")}\n`, { mode: 0o600 });
  say(`made this computer's LiveKit key in ${keyFile}`);
}
chmodSync(keyFile, 0o600);
const [apiKey, apiSecret] = readFileSync(keyFile, "utf8").trim().split(/:\s*/);
// The app reads where to call from here.
callFile = join(voiceDir, "call.json");
writeFileSync(callFile, `${JSON.stringify({ url }, null, 2)}\n`, { mode: 0o600 });

if (await listening(port)) say(`LiveKit already listens on ${port}; using it`);
else {
  if (!onPath("livekit-server")) stop("livekit-server is not installed. macOS: `brew install livekit`. Linux and Windows: https://docs.livekit.io/transport/self-hosting/local/");
  start("livekit-server", "livekit-server", ["--config", join(here, "livekit.yaml"), "--key-file", keyFile]);
  await waitFor(port, "livekit-server");
}

// --- The LLM: any OpenAI-compatible server; Ollama's is the default.
const llmUrl = env.VOICE_LLM_URL || "http://127.0.0.1:11434/v1";
const llmModel = env.VOICE_LLM_MODEL || "qwen2.5:3b";
if (!env.VOICE_LLM_URL) {
  if (!onPath("ollama")) stop("Ollama is not installed (https://ollama.com), and VOICE_LLM_URL names no other server.");
  if (!(await listening(11434))) {
    start("ollama", "ollama", ["serve"]);
    await waitFor(11434, "ollama");
  }
  const have = await fetch("http://127.0.0.1:11434/api/tags").then((r) => r.json());
  if (!have.models?.some((m) => m.name === llmModel || m.name === `${llmModel}:latest`)) {
    say(`downloading ${llmModel} with Ollama`);
    if (spawnSync("ollama", ["pull", llmModel], { stdio: "inherit" }).status !== 0) stop(`could not download ${llmModel}.`);
  }
  // Loaded now, and kept loaded, so the first reply does not wait for the model.
  await fetch("http://127.0.0.1:11434/api/generate", { method: "POST", body: JSON.stringify({ model: llmModel, keep_alive: "30m" }) }).catch(() => undefined);
}

// --- Speech to text: whisper.cpp's server on the app's own model.
let sttUrl = env.VOICE_STT_URL;
if (!sttUrl) {
  const sttPort = 7890;
  sttUrl = `http://127.0.0.1:${sttPort}/inference`;
  if (await listening(sttPort)) say(`speech to text already listens on ${sttPort}; using it`);
  else {
    const target = process.platform === "win32" ? "windows-x64" : process.platform === "darwin" ? (process.arch === "x64" ? "macos-x64" : "macos-arm64") : "linux-x64";
    const server = first([join(repo, "assets", "whisper", target), ...installed("whisper")].map((dir) => join(dir, exe("whisper-server"))));
    if (!server) stop("whisper-server was not found. Build it with `bash tool/fetch_whisper.sh` (pwsh tool/fetch_whisper.ps1 on Windows), or install CommandSlate.");
    const model = first([env.VOICE_WHISPER_MODEL, ...modelRoots.map((root) => join(root, "whisper", "ggml-base.en.bin"))]);
    if (!model) stop("No whisper model. Download dictation's in Settings > Voice, or point VOICE_WHISPER_MODEL at a ggml model.");
    // Greedy and without the temperature fallback: the fastest decode, as a call needs.
    start("whisper-server", server, ["-m", model, "--host", "127.0.0.1", "--port", String(sttPort), "-l", "en", "-nt", "-bs", "5", "-nf"], { stdio: "ignore" });
    await waitFor(sttPort, "whisper-server");
  }
}

// --- Text to speech: the app's sidecar on a Piper voice (fast), or Kokoro (warmer, slower to start speaking).
const tts = {};
if (!env.VOICE_TTS_URL) {
  const profiles = ["dev-release", "release", "debug"].map((p) => join(repo, "rust", "kokoro-synth", "target", p));
  tts.VOICE_TTS_BIN = first([env.VOICE_TTS_BIN, ...[join(repo, "assets", "kokoro"), ...profiles, ...installed("kokoro")].map((dir) => join(dir, exe("kokoro-synth")))]);
  if (!tts.VOICE_TTS_BIN) stop("kokoro-synth was not found. Build it with `bash tool/build_kokoro_synth.sh`, or install CommandSlate.");
  tts.VOICE_TTS_ENGINE = env.VOICE_TTS_ENGINE === "kokoro" ? "kokoro" : "piper";
  if (tts.VOICE_TTS_ENGINE === "kokoro") {
    tts.VOICE_TTS_MODEL = first([env.VOICE_TTS_MODEL, ...modelRoots.map((root) => join(root, "kokoro-tts", "model.onnx"))]);
    const voices = modelRoots.map((root) => join(root, "kokoro-tts", "voices"));
    tts.VOICE_TTS_VOICE = first([env.VOICE_TTS_VOICE, ...voices.map((dir) => join(dir, "af_heart.bin")), ...voices.flatMap(binsIn)]);
    if (!tts.VOICE_TTS_MODEL || !tts.VOICE_TTS_VOICE) stop("No Kokoro voice. Download one in Settings > Voice.");
  } else {
    // A medium voice before a high one: it starts speaking several times sooner.
    const voices = modelRoots.flatMap((root) => onnxIn(join(root, "piper-tts", "voices")));
    tts.VOICE_TTS_MODEL = first([env.VOICE_TTS_MODEL, ...voices.filter((v) => /-(low|medium)\.onnx$/.test(v)), ...voices]);
    if (!tts.VOICE_TTS_MODEL) stop("No Piper voice. Download one in Settings > Voice (a medium voice is the fastest), or set VOICE_TTS_ENGINE=kokoro.");
  }
  say(`voice: ${tts.VOICE_TTS_VOICE ?? tts.VOICE_TTS_MODEL}`);
}

function filesIn(dir, suffix) {
  try {
    return readdirSync(dir).filter((name) => name.endsWith(suffix)).sort().map((name) => join(dir, name));
  } catch {
    return [];
  }
}
function onnxIn(dir) {
  return filesIn(dir, ".onnx").filter((path) => existsSync(`${path}.json`));
}
function binsIn(dir) {
  return filesIn(dir, ".bin");
}

say(`LiveKit ${url} | LLM ${llmModel} at ${llmUrl} | speech to text ${sttUrl}`);
say("ready: start a call from CommandSlate's bottom bar");
start("the voice agent", process.execPath, [join(here, "src", "agent.ts"), "start"], {
  cwd: here,
  env: { ...env, ...tts, LIVEKIT_URL: url, LIVEKIT_API_KEY: apiKey, LIVEKIT_API_SECRET: apiSecret, VOICE_LLM_URL: llmUrl, VOICE_LLM_MODEL: llmModel, VOICE_STT_URL: sttUrl },
});
