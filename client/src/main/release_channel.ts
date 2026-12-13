// The release channel this build was made for: bundles.mjs bakes
// CS_RELEASE_CHANNEL in, and it is empty for every other build. A packaged
// channel (`stable`, or `nightly`, its preview; see
// src/shared/release_channels.ts) keeps its own data root, its own Electron
// profile and its own update feed, so it runs beside another channel's app
// without touching that app's data.
import { dirname, join } from "node:path";

import * as Engine from "../engine/engine.ts";
import { RELEASE_CHANNELS, type ReleaseChannel } from "../shared/release_channels.ts";

declare const __CS_RELEASE_CHANNEL__: string;

export const releaseChannel: string = typeof __CS_RELEASE_CHANNEL__ === "string" ? __CS_RELEASE_CHANNEL__ : "";

/** What [releaseChannel] packages as; null for a dev build. */
export const channelInfo: ReleaseChannel | null = RELEASE_CHANNELS[releaseChannel] ?? null;

/**
 * The data root: COMMANDSLATE_DATA_DIR, else the platform's, which a channel
 * swaps for its own folder beside it (`dataDirName`).
 */
export function dataDirFor(env: NodeJS.ProcessEnv = process.env): string {
  if (env.COMMANDSLATE_DATA_DIR || !channelInfo) return Engine.defaultDataDir(env);
  return join(dirname(Engine.defaultDataDir(env)), channelInfo.dataDirName);
}
