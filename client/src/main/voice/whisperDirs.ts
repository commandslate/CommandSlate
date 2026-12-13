// Where dictation looks for whisper-cli and whisper-server, in order, kept
// apart from Electron so the order can be tested. A packaged app looks only
// in its own resources. A dev run looks in the checkout's
// assets/whisper/<target>/ (tool/fetch_whisper.sh stages it there, and
// `npm run dev` runs that script when the folder is missing), then in an
// installed CommandSlate's copy, so a dev run on a machine that has the app
// dictates before anything is built.
import { join, normalize } from "node:path";

type WhisperSearch = {
  platform: NodeJS.Platform;
  arch: string;
  packaged: boolean;
  /** `process.resourcesPath` when packaged. */
  resourcesPath?: string;
  /** The checkouts this app runs from. */
  repoRoots: string[];
  home: string;
};

/** The staging dir name for this platform; Apple Silicon looks in `macos-arm64`. */
export function whisperTarget(platform: NodeJS.Platform, arch: string): string {
  if (platform === "win32") return "windows-x64";
  if (platform === "darwin") return arch === "x64" ? "macos-x64" : "macos-arm64";
  return "linux-x64";
}

/**
 * The runtimes an installed CommandSlate carries: its resources/whisper,
 * stable and nightly. Windows has none here: its dev runtime is a
 * prebuilt download (tool/fetch_whisper.ps1), not a build.
 */
export function installedWhisperDirs(platform: NodeJS.Platform, home: string): string[] {
  // The "(React)" names are older installs' app names.
  const react = ["CommandSlate", "CommandSlate Nightly", "CommandSlate (React)", "CommandSlate Nightly (React)"];
  if (platform === "linux") return [...react.map((name) => join("/opt", name, "resources", "whisper"))];
  if (platform === "darwin") {
    const roots = ["/Applications", join(home, "Applications")];
    return roots.flatMap((root) => react.map((name) => join(root, `${name}.app`, "Contents", "Resources", "whisper")));
  }
  return [];
}

/** Every dir that may hold the runtime, in the order they are tried. */
export function whisperSearchDirs(s: WhisperSearch): string[] {
  if (s.packaged) return s.resourcesPath ? [normalize(join(s.resourcesPath, "whisper"))] : [];
  const target = whisperTarget(s.platform, s.arch);
  const dirs = [...s.repoRoots.map((root) => join(root, "assets", "whisper", target)), ...installedWhisperDirs(s.platform, s.home)];
  return [...new Set(dirs.map((d) => normalize(d)))];
}
