// Packages the desktop client for one release channel (src/shared/release_channels.ts):
// `stable`, or `nightly`, its preview. CS_RELEASE_CHANNEL
// names it, as it does for the bundles; tool/package_react_macos.sh and
// tool/package_react_linux.sh set it and run this with --config.
//
// macOS: a signed, notarized, hardened arm64 app as a DMG (to install) and a
// zip (what electron-updater downloads), with latest-mac.yml.
// Linux: an x64 AppImage and .deb, with latest-linux.yml. A .deb's sidecars add their own libraries to Depends through
// CS_DEB_DEPENDS (tool/deb_depends.sh).
//
// Windows: an x64 NSIS installer, with latest.yml (tool/package_react_windows.sh).
// It is NOT code signed yet, so SmartScreen warns on first run.
//
// No unbranded package is made here.
import { RELEASE_CHANNELS, feedUrl } from "./src/shared/release_channels.ts";

const name = process.env.CS_RELEASE_CHANNEL ?? "";
const channel = RELEASE_CHANNELS[name];
if (!channel) {
  throw new Error(`CS_RELEASE_CHANNEL is '${name}'; package for one of: ${Object.keys(RELEASE_CHANNELS).join(", ")}`);
}

// The engine and our agents are single files, .exe on Windows.
const exe = process.platform === "win32" ? ".exe" : "";

const artifactName = `${channel.artifactStem}-\${version}-\${arch}.\${ext}`;

// electron-builder's own default list, which `depends` replaces: it names
// what Electron opens at run time (libnotify, libsecret, xdg-utils), which no
// ELF lists. Then every library the app's ELF files link, read off the built
// app on the build image (tool/package_react_linux.sh).
const electronDepends = ["libgtk-3-0", "libnotify4", "libnss3", "libxss1", "libxtst6", "xdg-utils", "libatspi2.0-0", "libuuid1", "libsecret-1-0"];
const sidecarDepends = (process.env.CS_DEB_DEPENDS ?? "")
  .split(",")
  .map((d) => d.trim())
  .filter(Boolean);

export default {
  appId: channel.appId,
  productName: channel.productName,
  copyright: "Copyright © CommandSlate",
  directories: { output: "release", buildResources: "build" },
  // Everything the app runs is bundled into dist/, electron-updater included.
  files: [
    "dist/**",
    "package.json",
    // The mark main.ts sets on the window (Linux) and a dev run's Dock.
    "assets/icon.png",
    "assets/icon-macos.png",
    // The macOS menu bar's tray icon (tray.ts), a template image and its Retina cut.
    "assets/trayTemplate.png",
    "assets/trayTemplate@2x.png",
    "!dist/**/*.map",
    "!node_modules/**",
  ],
  // Each where main.ts and the engine look first: process.resourcesPath
  // (Contents/Resources on macOS, resources/ beside the executable on Linux).
  extraResources: [
    // main.ts's engineExecutable, which also serves the agents' tools.
    { from: `resources/cs-engine${exe}`, to: `cs-engine${exe}` },
    // Our own agents, beside the engine that starts them (rust/slate).
    { from: `resources/slate${exe}`, to: `slate${exe}` },
    { from: `resources/slate-agent${exe}`, to: `slate-agent${exe}` },
    // Read-aloud's sidecar and dictation's runtime (main/voice/paths.ts).
    { from: "resources/kokoro", to: "kokoro" },
    { from: "resources/whisper", to: "whisper" },
    // The full licence texts Settings > About points to.
    { from: "../THIRD_PARTY_LICENCES.md", to: "THIRD_PARTY_LICENCES.md" },
    // Plugins shipped with CommandSlate (seeded into <data>/plugins on start).
    { from: "bundled-plugins", to: "bundled-plugins" },
  ],
  asar: true,
  // `commandslate://` links (src/shared/pairingLink.ts): CFBundleURLTypes on
  // macOS, the launcher's x-scheme-handler MimeType on Linux. Both channels
  // answer the scheme; the OS opens whichever it has for it.
  protocols: [{ name: "CommandSlate link", schemes: ["commandslate"] }],
  // The mark from the design repo (command-slate-design logo/app-mark): the
  // macOS cut as an .icns, the flat cut for Linux.
  mac: {
    icon: "build/icon.icns",
    category: "public.app-category.developer-tools",
    target: [
      { target: "dmg", arch: ["arm64"] },
      { target: "zip", arch: ["arm64"] },
    ],
    hardenedRuntime: true,
    gatekeeperAssess: false,
    entitlements: "build/entitlements.mac.plist",
    entitlementsInherit: "build/entitlements.mac.plist",
    minimumSystemVersion: "14.0",
    notarize: true,
    // Dictation's Apple Speech helper (main/voice/paths.ts), macOS only.
    extraResources: [{ from: "resources/apple-speech", to: "apple-speech" }],
    // The local network prompt the client asks for (main.ts).
    extendInfo: {
      NSLocalNetworkUsageDescription: "CommandSlate reaches dev servers and devices on your network for the browser preview and your agents.",
      NSMicrophoneUsageDescription: "CommandSlate uses the microphone to dictate into a thread. Speech is transcribed on this Mac and never uploaded.",
      // Apple Speech dictation; SpeechAnalyzer runs on this Mac only.
      NSSpeechRecognitionUsageDescription: "CommandSlate can transcribe your dictation with Apple Speech. It runs on this Mac and nothing is uploaded.",
    },
    artifactName,
  },
  dmg: { title: channel.productName, artifactName },
  win: {
    icon: "build/icon.ico",
    target: [{ target: "nsis", arch: ["x64"] }],
    artifactName,
  },
  // Per user, so installing and updating need no administrator.
  nsis: { oneClick: true, perMachine: false, deleteAppDataOnUninstall: false },
  linux: {
    icon: "build/icons",
    target: [
      { target: "AppImage", arch: ["x64"] },
      { target: "deb", arch: ["x64"] },
    ],
    category: "Development",
    executableName: channel.linuxName,
    synopsis: "Agentic desktop workspace",
    description: "CommandSlate, the agentic desktop workspace.",
    maintainer: "CommandSlate <support@commandslate.ai>",
    vendor: "CommandSlate",
    // The launcher is <linuxName>.desktop, and Electron takes the window's
    // app_id / WM_CLASS from desktopName (extraMetadata below), so the
    // launcher's StartupWMClass and the running window agree.
    syncDesktopName: true,
    artifactName,
  },
  extraMetadata: { desktopName: `${channel.linuxName}.desktop` },
  // The static type-2 AppImage runtime (20251108). The default, legacy
  // one loads libfuse.so.2, which Ubuntu 24.04 and later no longer install,
  // so the AppImage would not open on a clean desktop.
  toolsets: { appimage: "1.0.3" },
  deb: {
    packageName: channel.linuxName,
    depends: [...new Set([...electronDepends, ...sidecarDepends])],
    // The engine and the agents it runs work in git repos.
    recommends: ["git"],
  },
  publish: { provider: "generic", url: feedUrl(channel), channel: "latest" },
};
