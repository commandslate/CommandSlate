// What turning the voice call on fetches, each from its own project's
// release at a pinned version and checked against a pinned hash before it is
// used: the LiveKit server, llama.cpp's server, Node and the voice agent's
// packages (the npm lockfile beside the agent names every one), and a
// language model.
// All of it lands under `<data>/voice/`, and nothing is fetched before the
// operator asks.
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import type { VoiceCallModel } from "../../shared/voiceCall.ts";
import { fetchTo, type DownloadFile } from "./downloads.ts";

type Progress = (received: number, total: number) => void;

/** An archive and where its executable sits once unpacked. */
type Tool = { dir: string; url: string; bytes: number; sha256: string; headers?: Record<string, string>; bin: string };

const LIVEKIT = "1.14.1";
const livekitRelease = (asset: string) => `https://github.com/livekit/livekit/releases/download/v${LIVEKIT}/${asset}`;

/**
 * LiveKit publishes no macOS build of its own; Homebrew's bottle of the same
 * release is the build macOS users get, so that is fetched (its registry
 * wants the anonymous token below on every pull).
 */
const LIVEKIT_TOOLS: Record<string, Tool> = {
  "darwin-arm64": {
    dir: `livekit-${LIVEKIT}`,
    url: "https://ghcr.io/v2/homebrew/core/livekit/blobs/sha256:52b4edad3b8c1aef3a4b7be343de5e86b91ff6ae57e2d18fd7a7bab852f8fab3",
    bytes: 19050299,
    sha256: "52b4edad3b8c1aef3a4b7be343de5e86b91ff6ae57e2d18fd7a7bab852f8fab3",
    headers: { Authorization: "Bearer QQ==" },
    bin: join("livekit", LIVEKIT, "bin", "livekit-server"),
  },
  "linux-x64": {
    dir: `livekit-${LIVEKIT}`,
    url: livekitRelease(`livekit_${LIVEKIT}_linux_amd64.tar.gz`),
    bytes: 21037501,
    sha256: "29343c0fec9fd0ef87e68fd339eb7aae4b8c9c22217db7b5695bb0290f91eb54",
    bin: "livekit-server",
  },
  "win32-x64": {
    dir: `livekit-${LIVEKIT}`,
    url: livekitRelease(`livekit_${LIVEKIT}_windows_amd64.zip`),
    bytes: 21302160,
    sha256: "e97e314cde8907ed0a99aebca43f569f9e1ddb0a04e995c37bd04c4acf202734",
    bin: "livekit-server.exe",
  },
};

const LLAMA = "b13792";
const llamaRelease = (asset: string) => `https://github.com/ggml-org/llama.cpp/releases/download/${LLAMA}/llama-${LLAMA}-bin-${asset}`;

const LLAMA_TOOLS: Record<string, Tool> = {
  "darwin-arm64": {
    dir: `llama-${LLAMA}`,
    url: llamaRelease("macos-arm64.tar.gz"),
    bytes: 17968696,
    sha256: "9a8e82addf5aefb2f08de4264abaa7f9cf4647c045371f86dd74c5feba30abd2",
    bin: join(`llama-${LLAMA}`, "llama-server"),
  },
  "linux-x64": {
    dir: `llama-${LLAMA}`,
    url: llamaRelease("ubuntu-x64.tar.gz"),
    bytes: 24874748,
    sha256: "7529fb6e7737c5cabea88703ca02d604482d3557c81c079ae6a5c9054fac32b5",
    bin: join(`llama-${LLAMA}`, "llama-server"),
  },
  "win32-x64": {
    dir: `llama-${LLAMA}`,
    url: llamaRelease("win-cpu-x64.zip"),
    bytes: 27820007,
    sha256: "1e39b545b983fac538987761af0f28989606d8886d16d9f82e7e79c3afeec4eb",
    bin: "llama-server.exe",
  },
};

/**
 * The agent's own Node. The app's executable can run as Node, but it carries
 * its own WebRTC, and the agent's LiveKit library loads a second one into
 * the same process; a plain Node keeps them apart.
 */
const NODE = "v24.24.0";
const nodeRelease = (asset: string) => `https://nodejs.org/dist/${NODE}/node-${NODE}-${asset}`;

const NODE_TOOLS: Record<string, Tool> = {
  "darwin-arm64": {
    dir: `node-${NODE}`,
    url: nodeRelease("darwin-arm64.tar.gz"),
    bytes: 53188409,
    sha256: "a729e07b7a04780eaf657544ab0a6d6c25a64a06f835cbc4caf50d9fe4126e14",
    bin: join(`node-${NODE}-darwin-arm64`, "bin", "node"),
  },
  "linux-x64": {
    dir: `node-${NODE}`,
    url: nodeRelease("linux-x64.tar.gz"),
    bytes: 58536341,
    sha256: "dde10a3a9dc4b3a942ecd0aef322dd9ed3ad869eebe7988cfba8101efd6ea937",
    bin: join(`node-${NODE}-linux-x64`, "bin", "node"),
  },
  "win32-x64": {
    dir: `node-${NODE}`,
    url: nodeRelease("win-x64.zip"),
    bytes: 37858374,
    sha256: "97cde0e6f2bfc44422cdb37ea507ca06f257b8bd70852ee532d44684e46561fc",
    bin: join(`node-${NODE}-win-x64`, "node.exe"),
  },
};

const platform = `${process.platform}-${process.arch}`;

/** Whether the server and the model runtime are both built for this computer. */
export const voiceCallSupported = () => platform in LIVEKIT_TOOLS && platform in LLAMA_TOOLS && platform in NODE_TOOLS;

export const voiceDir = (dataDir: string) => join(dataDir, "voice");
const binDir = (dataDir: string) => join(voiceDir(dataDir), "bin");
const modelsDir = (dataDir: string) => join(voiceDir(dataDir), "models");
export const agentDir = (dataDir: string) => join(voiceDir(dataDir), "agent");

const toolPath = (dataDir: string, tool: Tool | undefined) => {
  if (!tool) return null;
  const path = join(binDir(dataDir), tool.dir, tool.bin);
  return existsSync(path) ? path : null;
};

export const livekitServer = (dataDir: string) => toolPath(dataDir, LIVEKIT_TOOLS[platform]);
export const llamaServer = (dataDir: string) => toolPath(dataDir, LLAMA_TOOLS[platform]);
export const agentNode = (dataDir: string) => toolPath(dataDir, NODE_TOOLS[platform]);

/** The model file, when it is whole. */
export function languageModel(dataDir: string, model: VoiceCallModel): string | null {
  const path = join(modelsDir(dataDir), model.fileName);
  try {
    return statSync(path).size === model.bytes ? path : null;
  } catch {
    return null;
  }
}

/** Runs [command] to its end; its last words are the error when it fails. */
function run(command: string, args: string[], signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ["ignore", "ignore", "pipe"], signal, windowsHide: true });
    let said = "";
    child.stderr.on("data", (chunk: Buffer) => (said = (said + chunk.toString()).slice(-600)));
    child.on("error", reject);
    child.on("exit", (code) => (code === 0 ? resolve() : reject(new Error(`${command} failed (${code}): ${said.trim()}`))));
  });
}

/** macOS, Linux and Windows 10 on all carry a `tar` that reads these archives; Windows' also reads a zip. */
// Windows' own tar by its path: another tar ahead of it on PATH reads a drive letter as a remote host.
const TAR = process.platform === "win32" ? join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe") : "tar";
const unpack = (archive: string, into: string, signal: AbortSignal, strip = 0) => run(TAR, ["-xf", archive, "-C", into, ...(strip ? [`--strip-components=${strip}`] : [])], signal);

async function fetchOne(file: DownloadFile, signal: AbortSignal, progress?: Progress): Promise<void> {
  mkdirSync(dirname(file.dest), { recursive: true });
  const part = `${file.dest}.part`;
  try {
    await fetchTo(file, part, signal, progress && ((received, total) => progress(received, total ?? file.bytes)));
    renameSync(part, file.dest);
  } catch (e) {
    rmSync(part, { force: true });
    throw e;
  }
}

/** Unpacks beside its place and moves in whole, so a cut-off install is never taken for one. */
async function installTool(dataDir: string, tool: Tool, signal: AbortSignal, progress: Progress): Promise<void> {
  const dir = join(binDir(dataDir), tool.dir);
  if (existsSync(join(dir, tool.bin))) return;
  const archive = join(binDir(dataDir), `${tool.dir}.download`);
  const staging = `${dir}.part`;
  try {
    await fetchOne({ url: tool.url, dest: archive, bytes: tool.bytes, reportProgress: true, digest: { algorithm: "sha256", encoding: "hex", value: tool.sha256 }, headers: tool.headers }, signal, progress);
    rmSync(staging, { recursive: true, force: true });
    mkdirSync(staging, { recursive: true });
    await unpack(archive, staging, signal);
    if (process.platform !== "win32") chmodSync(join(staging, tool.bin), 0o755);
    rmSync(dir, { recursive: true, force: true });
    renameSync(staging, dir);
  } finally {
    rmSync(archive, { force: true });
    rmSync(staging, { recursive: true, force: true });
  }
}

export const installLivekit = (dataDir: string, signal: AbortSignal, progress: Progress) => installTool(dataDir, LIVEKIT_TOOLS[platform]!, signal, progress);
export const installLlama = (dataDir: string, signal: AbortSignal, progress: Progress) => installTool(dataDir, LLAMA_TOOLS[platform]!, signal, progress);
export const installNode = (dataDir: string, signal: AbortSignal, progress: Progress) => installTool(dataDir, NODE_TOOLS[platform]!, signal, progress);

export async function installLanguageModel(dataDir: string, model: VoiceCallModel, signal: AbortSignal, progress: Progress): Promise<void> {
  if (languageModel(dataDir, model)) return;
  const dest = join(modelsDir(dataDir), model.fileName);
  await fetchOne({ url: model.url, dest, bytes: model.bytes, reportProgress: true, digest: { algorithm: "sha256", encoding: "hex", value: model.sha256 } }, signal, progress);
}

/** The agent as the build leaves it: its bundle, its lockfile and its prompts (`bundles.mjs`). */
const shippedAgent = () => join(import.meta.dirname, "voice-call");

type Locked = { resolved?: string; integrity?: string; dev?: boolean; os?: string[]; cpu?: string[]; libc?: string[] };

const allows = (list: string[] | undefined, value: string) => !list || (list.includes(value) && !list.includes(`!${value}`)) || (list.every((item) => item.startsWith("!")) && !list.includes(`!${value}`));

/** The lockfile's packages this computer runs: no development ones, none built for another system. */
function lockedPackages(lock: string): [string, Locked][] {
  const packages = (JSON.parse(lock) as { packages: Record<string, Locked> }).packages;
  return Object.entries(packages).filter(
    // Our Linux builds are glibc ones.
    ([path, pkg]) => path.startsWith("node_modules/") && !pkg.dev && allows(pkg.os, process.platform) && allows(pkg.cpu, process.arch) && (!pkg.libc || pkg.libc.includes("glibc")),
  );
}

const NPM = "https://registry.npmjs.org/";
const AT_ONCE = 8;

/**
 * The agent's packages, as `npm ci` would lay them out, without running npm: each tarball comes from the npm registry and must match
 * the lockfile's hash. None of them runs an install script. [progress]
 * counts packages.
 */
export async function installAgent(dataDir: string, signal: AbortSignal, progress: Progress): Promise<void> {
  const dir = agentDir(dataDir);
  const lock = readFileSync(join(shippedAgent(), "package-lock.json"), "utf8");
  const stamp = createHash("sha256").update(`${platform}\n${lock}`).digest("hex");
  const stampFile = join(dir, "node_modules", ".commandslate-installed");
  const installed = existsSync(stampFile) && readFileSync(stampFile, "utf8") === stamp;
  if (!installed) {
    const packages = lockedPackages(lock);
    const staging = join(dir, "node_modules.part");
    rmSync(staging, { recursive: true, force: true });
    try {
      let next = 0;
      let done = 0;
      const worker = async () => {
        while (next < packages.length) {
          const index = next++;
          const [path, pkg] = packages[index]!;
          if (!pkg.resolved?.startsWith(NPM) || !pkg.integrity?.startsWith("sha512-")) throw new Error(`The voice agent's lockfile pins no npm tarball for ${path}.`);
          const tarball = join(staging, `.${index}.tgz`);
          await fetchOne({ url: pkg.resolved, dest: tarball, bytes: 0, reportProgress: false, digest: { algorithm: "sha512", encoding: "base64", value: pkg.integrity.slice("sha512-".length) } }, signal);
          const dest = join(staging, ...path.slice("node_modules/".length).split("/"));
          mkdirSync(dest, { recursive: true });
          // Every npm tarball holds one top folder.
          await unpack(tarball, dest, signal, 1);
          rmSync(tarball, { force: true });
          progress(++done, packages.length);
        }
      };
      await Promise.all(Array.from({ length: AT_ONCE }, worker));
      writeFileSync(join(staging, ".commandslate-installed"), stamp);
      rmSync(join(dir, "node_modules"), { recursive: true, force: true });
      renameSync(staging, join(dir, "node_modules"));
    } finally {
      rmSync(staging, { recursive: true, force: true });
    }
  }
  placeAgent(dataDir);
}

/**
 * The agent's own code, copied beside its packages so Node resolves them,
 * and copied again at each start so an updated app runs its own agent.
 */
export function placeAgent(dataDir: string): { script: string; prompts: string } {
  const dir = agentDir(dataDir);
  mkdirSync(dir, { recursive: true });
  cpSync(join(shippedAgent(), "agent.mjs"), join(dir, "agent.mjs"));
  rmSync(join(dir, "prompts"), { recursive: true, force: true });
  cpSync(join(shippedAgent(), "prompts"), join(dir, "prompts"), { recursive: true });
  return { script: join(dir, "agent.mjs"), prompts: join(dir, "prompts") };
}

/** Whether the agent's packages are the ones this app's lockfile names. */
export function agentInstalled(dataDir: string): boolean {
  try {
    const lock = readFileSync(join(shippedAgent(), "package-lock.json"), "utf8");
    const stamp = createHash("sha256").update(`${platform}\n${lock}`).digest("hex");
    return readFileSync(join(agentDir(dataDir), "node_modules", ".commandslate-installed"), "utf8") === stamp;
  } catch {
    return false;
  }
}

function bytesIn(path: string): number {
  try {
    const stat = statSync(path);
    if (!stat.isDirectory()) return stat.size;
    return readdirSync(path).reduce((sum, name) => sum + bytesIn(join(path, name)), 0);
  } catch {
    return 0;
  }
}

/** What the install holds on disk: the servers, the agent and its packages, the language models. */
export const installedBytes = (dataDir: string) => bytesIn(binDir(dataDir)) + bytesIn(agentDir(dataDir)) + bytesIn(modelsDir(dataDir));

/** Deletes everything an install fetched. The speech models are dictation's and read-aloud's too, so they stay. */
export function removeInstall(dataDir: string): void {
  for (const dir of [binDir(dataDir), agentDir(dataDir), modelsDir(dataDir)]) rmSync(dir, { recursive: true, force: true });
}
