// A packaged channel's updates (`stable` or the `nightly` preview):
// electron-updater on the channel's feed, which electron-builder
// bakes into the app (`publish` in electron-builder.config.mjs). macOS
// installs the zip; Linux replaces the AppImage in place, or installs the
// .deb with a password prompt, as the package the app came in says
// (electron-builder's `package-type`). With "Install updates when
// CommandSlate starts" on, what the check at start finds is downloaded and
// installed then, asking first while agents would stop; off, and for what a
// later check finds, the arrow waits for the operator. A build with no
// channel never checks.
import { app, dialog } from "electron";
import electronUpdater from "electron-updater";

import { l10n } from "../renderer/l10n.ts";
import { CHANNEL, type UpdateDownload } from "../shared/bridge.ts";
import { updateEngineLine } from "./engineUpgrade.ts";
import { handle, on } from "./handlers.ts";
import { releaseChannel } from "./release_channel.ts";

const CHECK_EVERY_MS = 10 * 60 * 1000;

/**
 * How long after start a download still counts as the check at start's: a
 * restart later than this would land in the middle of work, so the arrow
 * waits instead.
 */
const START_WINDOW_MS = 2 * 60 * 1000;

type UpdateHooks = {
  /** `autoUpdateOnStart`, read once at start. */
  installAtStart: boolean;
  /** Whether agents outlive the app (the session daemon setting): then an update stops none of them. */
  keepsSessions: () => boolean;
  /** How many sessions run in the engine; null when it cannot say. */
  runningSessions: () => Promise<number | null>;
  /** `wantsEarlyBuilds`: Early builds is on in Settings. Read on Windows only. */
  wantsEarlyBuilds: () => Promise<boolean>;
  /** Tells the windows the version waiting for the arrow, or null when none. */
  announce: (version: string | null) => void;
  /** Tells the windows how the update's download and install go, or null when neither is under way. */
  progress: (download: UpdateDownload | null) => void;
  /** Records a failure under Settings > Diagnostics' `update` area. */
  record: (message: string, error: Error) => void;
  /** Asks about unsaved edits a restart would drop; false to stay. */
  mayLeave: () => Promise<boolean>;
  /** The running engine's build id (its welcome's buildId); null for none, or no engine. */
  engineBuildId: () => string | null;
};

/** The version the arrow offers; null while none is waiting. */
let pending: string | null = null;
/** The engineBuildId the feed gives for [pending], unchecked; what the dialog says of the engine. */
let pendingEngineBuildId: unknown = null;
let installing = false;
/** The menu's Check for Updates; set once updates start, and only for a build that updates. */
let checkNow: (() => Promise<void>) | null = null;

/** Help > Check for Updates: checks now, then offers what it finds or says this is the latest. */
export async function checkForUpdatesFromMenu(): Promise<void> {
  const t = l10n.update;
  if (!checkNow) {
    await dialog.showMessageBox({ type: "info", message: t.notInThisBuild, buttons: ["OK"] });
    return;
  }
  await checkNow();
}

/** True to go ahead, asked only when running agents would stop. */
async function agreed(hooks: UpdateHooks, version: string): Promise<boolean> {
  if (hooks.keepsSessions()) return true;
  const running = await hooks.runningSessions();
  if (running === 0) return true;
  const t = l10n.update;
  const { response } = await dialog.showMessageBox({
    type: "question",
    message: t.available(version),
    detail: running === null ? t.agentsMaybeStop : t.agentsStop(running),
    buttons: [t.updateNow, t.notNow],
    defaultId: 0,
    cancelId: 1,
  });
  return response === 0;
}

export function startUpdates(hooks: UpdateHooks): void {
  handle(CHANNEL.pendingUpdate, () => pending);
  if (!releaseChannel || !app.isPackaged) {
    on(CHANNEL.installUpdate, () => {});
    return;
  }
  const { autoUpdater } = electronUpdater;
  // Nothing downloads unasked but the check at start's find, and nothing
  // installs on quit: an update goes in at start or from the arrow, never
  // behind a "Not now".
  autoUpdater.autoDownload = false;
  autoUpdater.autoInstallOnAppQuit = false;
  const started = Date.now();
  let startHandled = false;
  // The check at start's download, which installs once it lands.
  let atStart = false;
  // The arrow's press: download if need be, then restart into it.
  let wanted = false;
  // The version coming down (or going in), so the arrow can draw it; null when neither.
  let fetching: string | null = null;
  // The last whole percent reported, so a fast download sends ~100 events, not thousands.
  let reported = -1;

  /** Downloads [version], reporting its progress; [failed] runs when it does not come down. */
  const download = (version: string, failed: () => void) => {
    if (fetching !== version) {
      fetching = version;
      reported = -1;
      hooks.progress({ version, phase: "downloading", fraction: null });
    }
    autoUpdater.downloadUpdate().catch((e: Error) => {
      console.warn(`[update] ${e.message}`);
      failed();
      done();
    });
  };
  /** Clears the arrow's progress; the arrow still offers what is pending. */
  const done = () => {
    if (fetching === null) return;
    fetching = null;
    hooks.progress(null);
  };

  /** Restarts into [version]; [confirmed] when the arrow's dialog already asked. */
  const install = async (version: string, confirmed = false) => {
    if (installing) return;
    if ((!confirmed && !(await agreed(hooks, version))) || !(await hooks.mayLeave())) {
      // "Not now" leaves the arrow up.
      pending = version;
      hooks.announce(pending);
      return;
    }
    installing = true;
    pending = null;
    hooks.announce(null);
    // Unpacking and swapping the app takes a few seconds before it quits: the arrow says so.
    fetching = version;
    hooks.progress({ version, phase: "installing", fraction: 1 });
    autoUpdater.quitAndInstall();
  };

  autoUpdater.on("update-available", (info) => {
    if (installing) return;
    pending = info.version;
    // The pointer's own field (tool/react_release_common.sh), beside electron-updater's.
    pendingEngineBuildId = (info as { engineBuildId?: unknown }).engineBuildId ?? null;
    hooks.announce(pending);
    if (hooks.installAtStart && !startHandled && Date.now() - started < START_WINDOW_MS) {
      startHandled = true;
      atStart = true;
      download(info.version, () => {
        atStart = false;
      });
    }
  });
  autoUpdater.on("download-progress", (info) => {
    if (fetching === null || installing) return;
    const percent = Math.floor(info.percent);
    if (percent === reported) return;
    reported = percent;
    hooks.progress({ version: fetching, phase: "downloading", fraction: Math.min(1, Math.max(0, percent / 100)) });
  });
  autoUpdater.on("update-downloaded", (info) => {
    console.log(`[update] ${info.version} downloaded`);
    done();
    if (wanted) return void install(info.version, true);
    if (atStart) {
      atStart = false;
      // A download slower than the window would restart in the middle of work: the arrow waits.
      if (Date.now() - started < START_WINDOW_MS) void install(info.version);
    }
  });
  // A failed check or download comes here as well as to its own catch: recorded once.
  autoUpdater.on("error", (e) => {
    console.warn(`[update] ${e.message}`);
    hooks.record(installing || wanted || atStart ? "The update could not be downloaded or installed" : "Could not check for updates", e);
    // A failed install had taken the arrow down: put it back so the operator can try again.
    if (installing && fetching && !pending) {
      pending = fetching;
      hooks.announce(pending);
    }
    wanted = false;
    atStart = false;
    installing = false;
    done();
  });

  // The arrow (and Check for Updates) opens the update's details first.
  const offer = async () => {
    const version = pending;
    if (!version || installing || wanted) return;
    const t = l10n.update;
    // Said only: after the install the engine is relabeled only if the bundled binary agrees (engineUpgrade.ts).
    const engine = updateEngineLine(pendingEngineBuildId, hooks.engineBuildId());
    const engineLine = engine === "kept" ? ` ${t.engineKept}` : engine === "upgraded" ? ` ${t.engineUpgraded}` : "";
    const { response } = await dialog.showMessageBox({
      type: "info",
      message: t.dialogTitle(version),
      detail: `${hooks.keepsSessions() ? t.agentsKeepRunning : t.agentsWillStop}${engineLine}\n\n${t.restartDownloads}`,
      buttons: [t.restartToUpdate, t.notNow],
      defaultId: 0,
      cancelId: 1,
    });
    if (response !== 0) return;
    wanted = true;
    // Already downloaded answers at once; otherwise update-downloaded follows.
    download(version, () => {
      wanted = false;
    });
  };
  on(CHANNEL.installUpdate, () => void offer());

  // Windows only: the early feed first when Early builds is on, else the
  // stable one.
  const check = async () => {
    if (installing) return;
    if (process.platform === "win32" && (await hooks.wantsEarlyBuilds().catch(() => false))) {
      autoUpdater.channel = "early";
      autoUpdater.allowDowngrade = false;
      const early = await autoUpdater.checkForUpdates().catch(() => null);
      if (early?.isUpdateAvailable) return;
    }
    autoUpdater.channel = "latest";
    autoUpdater.allowDowngrade = false;
    await autoUpdater.checkForUpdates().catch(() => null);
  };
  void check();
  setInterval(() => void check(), CHECK_EVERY_MS);

  checkNow = async () => {
    const t = l10n.update;
    if (installing || wanted) return;
    // A version already waiting needs no second look.
    if (!pending) {
      let failed = false;
      autoUpdater.channel = "latest";
      autoUpdater.allowDowngrade = false;
      await autoUpdater.checkForUpdates().catch(() => {
        failed = true;
      });
      if (failed) {
        await dialog.showMessageBox({ type: "warning", message: t.checkFailed, buttons: ["OK"] });
        return;
      }
    }
    if (pending) return offer();
    await dialog.showMessageBox({ type: "info", message: t.upToDate(app.getVersion()), buttons: ["OK"] });
  };
}
