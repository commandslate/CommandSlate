// The channels the desktop client is packaged for, and what keeps each apart:
// read by electron-builder.config.mjs when it packages and by the main
// process at run time (release_channel.ts), so the two cannot disagree.
// Plain TypeScript with no imports, so Node loads it as it is.
//
// - `stable`: tagged v<X.Y.Z>-stable, the app at X.Y.Z.
// - `nightly`: its preview, tagged v<X.Y.Z>-nightly[.<n>], the app at
//   X.Y.Z-nightly.<pipeline>.
//
// X.Y.Z is this client's own version (client/package.json).
//
// Each has its own app id, its own name on disk and its own feed. Stable uses
// the data root `commandslate`; the nightly keeps a root of its own so it installs beside it.
// Stable once had its own root too, and brings it across (`movedFrom`).

export type ReleaseChannel = {
  /** CFBundleIdentifier, the Linux desktop id and Windows' AppUserModelId. */
  appId: string;
  /** The app's name on disk: `<productName>.app`, the Linux launcher's name. */
  productName: string;
  /** The file names' stem: `<artifactStem>-<version>-<arch>.<ext>`. */
  artifactStem: string;
  /** The Linux package and executable name (`/usr/bin/<linuxName>`, `/opt/<productName>`). */
  linuxName: string;
  /** The data root's folder name: the platform's `commandslate`, or one beside it. */
  dataDirName: string;
  /** A folder beside it this channel used before, whose data is brought across once (src/main/dataMove.ts). */
  movedFrom?: string;
  /** The feed's folder in the update bucket, under the project's slug. */
  feedPath: string;
  /** Whether this is a preview: the menus then name it "CommandSlate Nightly". */
  preview: boolean;
};

export const RELEASE_CHANNELS: Record<string, ReleaseChannel> = {
  stable: {
    appId: "ai.commandslate.react",
    productName: "CommandSlate",
    artifactStem: "CommandSlate",
    linuxName: "commandslate-react",
    dataDirName: "commandslate",
    movedFrom: "commandslate-react",
    feedPath: "desktop/stable",
    preview: false,
  },
  nightly: {
    appId: "ai.commandslate.nightly-react",
    productName: "CommandSlate Nightly",
    artifactStem: "CommandSlate-Nightly",
    linuxName: "commandslate-nightly-react",
    // The folder the nightly has always used, so an installed one keeps its threads.
    dataDirName: "commandslate-nightly-react",
    feedPath: "desktop/nightly",
    preview: true,
  },
};

/** The update bucket's public address; a feed is `<base>/<slug>/<feedPath>`. */
export const UPDATES_BASE_URL = "https://updates.commandslate.ai";
export const PROJECT_SLUG = "command-slate";

export const feedUrl = (channel: ReleaseChannel): string => `${UPDATES_BASE_URL}/${PROJECT_SLUG}/${channel.feedPath}`;
