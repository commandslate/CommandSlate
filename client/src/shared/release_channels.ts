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
  /** Where electron-updater reads this channel's `latest-*.yml` and files: a GitHub release's download folder. */
  feedUrl: string;
  /**
   * The one release whose assets this channel's every publish replaces. Stable has none:
   * each version has its own release, and GitHub's `latest` points at the newest.
   */
  rollingTag?: string;
  /** Whether this is a preview: the menus then name it "CommandSlate Nightly". */
  preview: boolean;
};

/** The repository releases are published to, and its releases' address. */
export const GITHUB_REPO = "techavate/CommandSlate";
const GITHUB_RELEASES_URL = `https://github.com/${GITHUB_REPO}/releases`;

export const RELEASE_CHANNELS: Record<string, ReleaseChannel> = {
  stable: {
    appId: "ai.commandslate.react",
    productName: "CommandSlate",
    artifactStem: "CommandSlate",
    linuxName: "commandslate-react",
    dataDirName: "commandslate",
    movedFrom: "commandslate-react",
    feedUrl: `${GITHUB_RELEASES_URL}/latest/download`,
    preview: false,
  },
  nightly: {
    appId: "ai.commandslate.nightly-react",
    productName: "CommandSlate Nightly",
    artifactStem: "CommandSlate-Nightly",
    linuxName: "commandslate-nightly-react",
    // The folder the nightly has always used, so an installed one keeps its threads.
    dataDirName: "commandslate-nightly-react",
    feedUrl: `${GITHUB_RELEASES_URL}/download/nightly`,
    rollingTag: "nightly",
    preview: true,
  },
};

export const feedUrl = (channel: ReleaseChannel): string => channel.feedUrl;
