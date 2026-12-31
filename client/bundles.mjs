// What `build.mjs` and `dev.mjs` both build: the main process (with the
// Effect engine client in src/engine), the preload bridge, and the renderer's
// Vite settings.
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { basename, resolve } from "node:path";

import react from "@vitejs/plugin-react";
import { build } from "esbuild";
import { build as buildPage } from "vite";

import { removeModuleTyping, writeAllModuleTypings, writeModuleTyping } from "./tool/scss-types.mjs";

export const here = import.meta.dirname;

const node = {
  bundle: true,
  platform: "node",
  target: "node22",
  external: ["electron"],
  sourcemap: true,
  logLevel: "warning",
  // A nightly's channel (src/main/release_channel.ts); empty otherwise.
  define: { __CS_RELEASE_CHANNEL__: JSON.stringify(process.env.CS_RELEASE_CHANNEL ?? "") },
};

/**
 * Builds and stages read-aloud's kokoro-synth sidecar in assets/kokoro, where
 * main/voice/paths.ts finds it in a checkout. It skips loudly without cargo or with COMMANDSLATE_SKIP_KOKORO_BUILD=1 and
 * a cargo error does not stop the build; only the licence guard fails it.
 */
export function buildKokoroSidecar() {
  const repo = resolve(here, "..");
  const [cmd, args] =
    process.platform === "win32"
      ? ["powershell", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", resolve(repo, "tool/build_kokoro_synth.ps1")]]
      : ["bash", [resolve(repo, "tool/build_kokoro_synth.sh")]];
  const run = spawnSync(cmd, args, { cwd: repo, stdio: "inherit" });
  if (run.error) console.warn(`kokoro-synth sidecar not built: ${run.error.message}`);
  else if (run.status !== 0) throw new Error(`${args.at(-1)} failed (exit ${run.status})`);
}

/**
 * Builds dictation's Apple Speech helper into assets/apple-speech on macOS,
 * where main/voice/paths.ts finds it in a checkout. Never stops the run: on a
 * failure dictation offers whisper.cpp only and the script says how to fix it.
 */
export function buildAppleSpeech() {
  if (process.platform !== "darwin") return;
  const repo = resolve(here, "..");
  const run = spawnSync("bash", [resolve(repo, "tool/build_apple_speech.sh")], { cwd: repo, stdio: "inherit" });
  if (run.error || run.status !== 0) console.warn(`[dev] apple-speech helper not built (${run.error?.message ?? `exit ${run.status}`}); dictation offers whisper.cpp only.`);
}

/**
 * Stages dictation's whisper.cpp runtime in assets/whisper/<target>/, where
 * main/voice/paths.ts finds it in a checkout, when it is not there yet: the
 * first `npm run dev` runs tool/fetch_whisper.sh (a build from source, a few
 * minutes, cached under build/whisper) or fetch_whisper.ps1 on Windows, with
 * its output in this terminal. It never stops the run: on a failure, or with
 * COMMANDSLATE_SKIP_WHISPER_BUILD=1, it says how to stage it by hand, and the
 * app falls back to an installed CommandSlate's runtime or explains at the mic.
 */
export function stageWhisper() {
  const repo = resolve(here, "..");
  const target = process.platform === "win32" ? "windows-x64" : process.platform === "darwin" ? (process.arch === "x64" ? "macos-x64" : "macos-arm64") : "linux-x64";
  const exe = process.platform === "win32" ? ".exe" : "";
  const staged = resolve(repo, "assets/whisper", target);
  if (["whisper-cli", "whisper-server"].every((name) => existsSync(resolve(staged, name + exe)))) return;
  const script = process.platform === "win32" ? "tool/fetch_whisper.ps1" : "tool/fetch_whisper.sh";
  const byHand = `Dictation's runtime is not staged in assets/whisper/${target}. Run ${script} from the repo root, then restart npm run dev.`;
  if (process.env.COMMANDSLATE_SKIP_WHISPER_BUILD === "1") {
    console.warn(`[dev] ${byHand} (COMMANDSLATE_SKIP_WHISPER_BUILD=1)`);
    return;
  }
  console.log(`[dev] Staging dictation's whisper.cpp runtime with ${script}, once (cached under build/whisper)...`);
  const [cmd, args] =
    process.platform === "win32" ? ["powershell", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", resolve(repo, script)]] : ["bash", [resolve(repo, script)]];
  const run = spawnSync(cmd, args, { cwd: repo, stdio: "inherit" });
  if (run.error || run.status !== 0) console.warn(`[dev] ${script} ${run.error ? `did not run: ${run.error.message}` : `failed (exit ${run.status})`}. ${byHand}`);
}

export async function buildMainAndPreload() {
  await build({
    ...node,
    entryPoints: [resolve(here, "src/main/main.ts")],
    format: "esm",
    outfile: resolve(here, "dist/main.mjs"),
    // CommonJS packages bundled into ESM (electron-updater) still call require.
    banner: { js: 'import { createRequire as __csCreateRequire } from "node:module"; const require = __csCreateRequire(import.meta.url);' },
  });
  // A sandboxed preload is CommonJS.
  await build({ ...node, entryPoints: [resolve(here, "src/preload/preload.ts")], format: "cjs", outfile: resolve(here, "dist/preload.cjs") });
  await buildVoiceAgent();
}

/**
 * The voice call's agent (`voice/`), as the app runs it once the call is
 * turned on: its own code in one file, the lockfile that names the packages
 * an install fetches, and its prompts (`src/main/voice/callInstall.ts`).
 */
async function buildVoiceAgent() {
  const repo = resolve(here, "..");
  const voice = resolve(repo, "voice");
  const out = resolve(here, "dist/voice-call");
  rmSync(out, { recursive: true, force: true });
  await build({ entryPoints: [resolve(voice, "src/agent.ts")], bundle: true, packages: "external", platform: "node", format: "esm", target: "node24", logLevel: "warning", outfile: resolve(out, "agent.mjs") });
  // Not under its own name: electron-builder leaves every package-lock.json out of the app.
  cpSync(resolve(voice, "package-lock.json"), resolve(out, "agent.lock.json"));
  cpSync(resolve(repo, "prompts/voice-call"), resolve(out, "prompts"), { recursive: true });
}

/** The file-type marks (Material Icon Theme, MIT). */
const fileTypes = resolve(here, "../assets/file_types");

/**
 * Serves the file-type marks under `file-types/` in dev and writes them
 * there in a build, so the renderer points an <img> at them rather than
 * importing them.
 */
function fileTypeMarks() {
  const marks = () => readdirSync(fileTypes).filter((f) => f.endsWith(".svg"));
  return {
    name: "file-type-marks",
    configureServer(server) {
      server.middlewares.use("/file-types", (req, res, next) => {
        const name = basename(decodeURIComponent((req.url ?? "").split("?")[0]));
        if (!marks().includes(name)) return next();
        res.setHeader("Content-Type", "image/svg+xml");
        res.end(readFileSync(resolve(fileTypes, name)));
      });
    },
    generateBundle() {
      for (const name of marks()) this.emitFile({ type: "asset", fileName: `file-types/${name}`, source: readFileSync(resolve(fileTypes, name)) });
    },
  };
}

/** The renderer's lucide-react, drawn in the icon pack Settings picks. */
const packedLucide = resolve(here, "src/renderer/ui/icons/lucidePacked.tsx");
/** Every Lucide icon by name for plugins, a lazy chunk that maps the real package's icons to their packed ones itself. */
const allLucide = resolve(here, "src/renderer/ui/icons/lucideAll.ts");

/**
 * Points every `lucide-react` import at the packed module, which alone
 * (with lucideAll.ts) reaches the real package, so an icon follows
 * Settings > Icons wherever it is drawn.
 */
function iconPacks() {
  return {
    name: "icon-packs",
    enforce: "pre",
    resolveId(source, importer) {
      if (source !== "lucide-react") return null;
      // Vite spells an importer with forward slashes and may add a query; resolve() puts it in this OS's spelling.
      const from = importer && resolve(importer.split("?")[0]);
      if (from === packedLucide || from === allLucide) return null;
      return packedLucide;
    },
  };
}

/** The theme table tokens.css is written from (tool/tokens.mjs). */
const tokenTable = resolve(here, "src/renderer/styles/tokens");

/** Runs tool/tokens.mjs in a fresh Node, so it reads the table as saved; throws when it fails. */
function writeTokens() {
  const run = spawnSync(process.execPath, [resolve(here, "tool/tokens.mjs")], { cwd: here, stdio: "inherit" });
  if (run.error || run.status !== 0) throw new Error(`tool/tokens.mjs failed${run.error ? `: ${run.error.message}` : ` (exit ${run.status})`}`);
}

/**
 * Writes tokens.css from the theme table before a build or dev server
 * starts (build.mjs, dev.mjs and Storybook all load this plugin), and again
 * whenever a dev server sees the table saved, so the page picks it up.
 */
function designTokens() {
  return {
    name: "design-tokens",
    buildStart: writeTokens,
    configureServer(server) {
      server.watcher.add(tokenTable);
      server.watcher.on("change", (file) => {
        if (!file.startsWith(tokenTable) || file.endsWith(".test.ts")) return;
        try {
          writeTokens();
        } catch (error) {
          server.config.logger.error(String(error));
        }
      });
    },
  };
}

/**
 * Keeps every CSS module's class-name typing (tool/scss-types.mjs) current
 * while a dev server or Storybook runs: all of them as it starts, then one
 * whenever its module is saved, added or deleted. A build does not need them.
 */
function scssTypes() {
  return {
    name: "scss-module-types",
    apply: "serve",
    configureServer(server) {
      writeAllModuleTypings();
      const write = (file) => {
        if (!file.endsWith(".module.scss")) return;
        try {
          writeModuleTyping(file);
        } catch (error) {
          // A module that does not compile yet keeps its last typing; Vite shows the Sass error itself.
          server.config.logger.warn(`[scss-types] ${file}: ${error.message.split("\n")[0]}`);
        }
      };
      server.watcher.on("change", write);
      server.watcher.on("add", write);
      server.watcher.on("unlink", (file) => file.endsWith(".module.scss") && removeModuleTyping(file));
    },
  };
}

// A class reads as its file and name in DevTools, e.g. `UserMessage_bubble`.
// Two stylesheets must not share a file name, or their classes collide.
const css = { modules: { generateScopedName: (name, file) => `${basename(file).replace(/\.module\.scss.*$/, "")}_${name}` } };

export const renderer = {
  root: resolve(here, "src/renderer"),
  base: "./",
  plugins: [designTokens(), scssTypes(), iconPacks(), react(), fileTypeMarks()],
  css,
};

/**
 * The page a paired phone opens (`src/main/phone/`), in dist/phone: a bundle
 * of its own, since it carries none of the app and runs in the phone's
 * browser rather than Electron's.
 */
export async function buildPhonePage() {
  // The oldest that draw light-dark() themselves; see build.mjs for what a rewrite of it breaks.
  const target = ["safari17.5", "ios17.5", "chrome123", "firefox120"];
  // React's production build, as in build.mjs; a dev server started after this has a NODE_ENV of its own.
  const was = process.env.NODE_ENV;
  process.env.NODE_ENV = "production";
  await buildPage({
    root: resolve(here, "src/renderer/phone"),
    configFile: false,
    base: "./",
    plugins: [designTokens(), react()],
    css,
    mode: "production",
    logLevel: "warn",
    build: { outDir: resolve(here, "dist/phone"), emptyOutDir: true, target, cssTarget: target },
  });
  if (was === undefined) delete process.env.NODE_ENV;
  else process.env.NODE_ENV = was;
}
