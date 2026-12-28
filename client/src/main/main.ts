// The main process: the workspace window, the threads popped out of it,
// and the engine connection every window shares. It holds no state of its own beyond that connection; the engine
// owns sessions, threads and chats, so quitting this loses nothing.
import { createSocket } from "node:dgram";
import { existsSync, readFileSync, statSync } from "node:fs";
import { mkdtemp, writeFile } from "node:fs/promises";
import { homedir, networkInterfaces, tmpdir } from "node:os";
import { basename, delimiter, dirname, isAbsolute, join, resolve } from "node:path";

import { app, BrowserWindow, dialog, Notification, powerMonitor, safeStorage, screen, session, shell } from "electron";
import { Effect, Fiber } from "effect";

import * as Engine from "../engine/engine.ts";
import type { Reply } from "../engine/wire.ts";
import { electronTokenVault, EnvironmentsStore } from "./environmentsStore.ts";
import { EnvironmentManager, LOCAL_ENV_ID } from "./environmentManager.ts";
import {
  CHANNEL,
  type Answer,
  type BridgeEvent,
  type DragOutSeen,
  type EngineStatus,
  type FilePick,
  type FolderPick,
  type HostFileSource,
  type HostFileTarget,
  type Machine,
  type MenuCommand,
  type MenuState,
  type PermissionAnswer,
  type RelayedDiagnostic,
  type RelayedThreads,
  type RequestBody,
  type ScreenPoint,
  type SshTargetRequest,
  type SystemPermission,
  type WorkspaceCommand,
  teammateOfKey,
} from "../shared/bridge.ts";
import { l10n } from "../renderer/l10n.ts";
import { answerLocal, keepFramesLocal, registerLocalScheme, serveLocalFiles } from "./localFiles.ts";
import { forgetHostCopies, sweepHostCopies } from "./hostCopies.ts";
import { copyFromHost, copyPlaceOf, forgetHostFiles, sendToHost, type AskHost } from "./hostFiles.ts";
import { HostTunnels, type Forwarded } from "./hostTunnels.ts";
import { localNetworkAccess } from "./localNetwork.ts";
import { sshConfigHosts } from "./sshTargets.ts";
import { loginItem, setLoginItem } from "./loginItem.ts";
import { refreshService, serviceState, setService, thisHost, type ServiceSpec } from "./backgroundService.ts";
import { serveBrowserDriver } from "./browserDriver/serve.ts";
import { isBrowserControlNotice } from "../shared/browserControl.ts";
import type { PhoneAction } from "../shared/phone.ts";
import { APP_LINK_SCHEME, isAppLink, pairingCodeOf } from "../shared/pairingLink.ts";
import { captureWindow } from "./capture.ts";
import { createGateway } from "./gateway/gateway.ts";
import { handle, on, registry, windowOf, type Caller } from "./handlers.ts";
import { placePopped, type Rect } from "./poppedPlacement.ts";
import { dragOutVerdict } from "./dragOut.ts";
import { serveEditableFiles } from "./editableFiles.ts";
import { createPromptStash } from "./promptStash.ts";
import { holdsEdits, mayDropEdits, serveUnsavedEdits } from "./unsavedEdits.ts";
import { attachEditContextMenu } from "./editContextMenu.ts";
import { attachWebviewContextMenu } from "./webviewContextMenu.ts";
import { limitBrowserPermissions } from "./browserPermissions.ts";
import { openIn, openInApps } from "./editors.ts";
import { serveAppearance } from "./appearance.ts";
import { serveContextMenu } from "./contextMenu.ts";
import { serveMenuButton, setAppMenu, setOpenInBrowser } from "./menu.ts";
import { dropPluginFile, safeDropName } from "./pluginDrops.ts";
import { keepPluginMediaAnonymous } from "./pluginMedia.ts";
import { countWindowDrags, serveDiagnostics } from "./diagnostics.ts";
import { serveNotices } from "./notices.ts";
import { linkFeed } from "./phone/link.ts";
import { createPhone } from "./phone/phone.ts";
import { serveStarRepo } from "./starRepo.ts";
import { servePlugins } from "./plugins/serve.ts";
import { serveScratchPages } from "./scratchPages.ts";
import { serveVoice } from "./voice/serve.ts";
import { channelInfo, dataDirFor } from "./release_channel.ts";
import { adoptOldData } from "./dataMove.ts";
import { serveWindowControls, titleBarOptions } from "./titleBar.ts";
import { startUpdates } from "./updates.ts";
import { buildIdOf, buildIdOfSync, engineFolder, keepEngineCurrent, stableEngine } from "./engineUpgrade.ts";
import { startTray, trayHostPresent, type AppTray } from "./tray.ts";

const here = import.meta.dirname;
const dataDir = dataDirFor();
// Before the engine or the Electron profile open the data root, so they find the old folder's threads in it.
if (channelInfo?.movedFrom && !process.env.COMMANDSLATE_DATA_DIR) {
  adoptOldData(join(dirname(dataDir), channelInfo.movedFrom), dataDir, (line) => console.log(line));
}

/**
 * The whole UI in the operator's own browser, in any number of tabs beside
 * these windows (`gateway/`). It starts on the first "Open in browser".
 */
const gateway = createGateway({
  registry,
  rendererDir: join(here, "renderer"),
  answerLocal: (request) => answerLocal(dataDir, request),
  portFile: join(dataDir, "gateway.json"),
  log: (line) => console.log(line),
});

/** The operator's threads on their own phone, over their own Tailscale network (`phone/`); off until Settings turns it on. */
const phone = createPhone({
  dataDir,
  pageDir: join(here, "phone"),
  link: (feed) => linkFeed(dataDir, feed),
  changed: (status) => send({ type: "phone", status }),
  log: (line) => console.log(line),
  // Read when a phone asks, which is long after the stash below is made.
  stash: {
    list: () => promptStash.list(),
    keep: async (text) => {
      const kept = await promptStash.keep({ text });
      if (kept.ok) send({ type: "promptStash" });
      return kept.ok;
    },
    drop: async (id) => {
      const gone = await promptStash.remove(id, false);
      if (gone) send({ type: "promptStash" });
      return gone;
    },
  },
});

/** The engine to start when none is running: the override, the bundled one, else a dev build. */
function engineExecutable(): string | undefined {
  const name = process.platform === "win32" ? "cs-engine.exe" : "cs-engine";
  const repo = resolve(here, "../..");
  const candidates = [
    process.env.CS_ENGINE,
    join(process.resourcesPath ?? "", name),
    join(repo, "rust/engine/target/release", name),
    join(repo, "rust/engine/target/debug", name),
  ];
  return candidates.find((c): c is string => !!c && existsSync(c));
}

let engine: Engine.Engine | null = null;
let status: EngineStatus = { state: "starting", dataDir };

/** An agent's browser request with no window here to answer it, as the agent is told. */
const NO_WINDOW_FOR_BROWSER =
  "No CommandSlate window is open for this thread, so its browser is not on screen. Ask the operator to open CommandSlate and the thread, then try again.";

const environmentsStore = new EnvironmentsStore(dataDir, electronTokenVault(safeStorage));
const envManager = new EnvironmentManager({
  store: environmentsStore,
  // A computer that slept or left the network is seen gone within 15 s, not 25: until then every ask of it waits.
  heartbeatMs: 5_000,
  onEvent: (environmentId, event) => {
    if (event.type === "output" && hostTunnels.output(event.sessionId, event.bytes)) return;
    if (event.type === "notice" && event.reply.type === "tunnelClosed") return hostTunnels.closed(event.reply.tunnelId);
    if (event.type === "output") {
      sendTo({ type: "output", sessionId: event.sessionId, bytes: event.bytes, environmentId }, sessionSubs.get(event.sessionId));
    } else if (event.type === "lines") {
      sendTo({ type: "lines", sessionId: event.sessionId, count: event.lines.length, environmentId }, sessionSubs.get(event.sessionId));
    } else if (event.reply.type === "threadChatUpdate" && typeof (event.reply as { threadId?: unknown }).threadId === "string") {
      const tid = (event.reply as { threadId: string }).threadId;
      sendTo({ type: "notice", reply: event.reply, environmentId }, threadSubs.get(tid));
    } else {
      // This app said it answers every agent's browser request (brw2): with no window to, it says so.
      const arbitrates = () => envManager.listStatuses().find((e) => e.id === environmentId)?.capabilities?.includes("brw2") === true;
      if (isBrowserControlNotice(event.reply) && !live(mainWindow) && !live(poppedWindows.get(event.reply.threadId)) && arbitrates()) {
        const { workspaceDir, threadId, request } = event.reply;
        const result = { requestId: request.requestId, status: "unavailable" as const, message: NO_WINDOW_FOR_BROWSER };
        void envManager.ask(environmentId, { type: "browserControlResult", workspaceDir, threadId, result }, 30_000);
      }
      // A paired computer's confirm or sign-in (prompt1) brings the window up as this computer's does.
      // With no window it is left to that computer's own, so it is not refused from here.
      if ((event.reply.type === "outsideApproval" || event.reply.type === "operatorConfirm") && live(mainWindow)) raiseMainWindow(mainWindow);
      send({ type: "notice", reply: event.reply, environmentId });
    }
  },
  onChange: (environments) => {
    // A host gone from here takes its open tunnels with it.
    for (const env of environments) if (env.state !== "ready") hostTunnels.dropConnections(env.id);
    send({ type: "environments", environments });
  },
});
/** Asks a paired computer's engine, for the files sent to and copied from it. */
const askHost: AskHost = (environmentId, body, timeoutMs) => envManager.ask(environmentId, body, timeoutMs);
/** A paired computer's dev servers, opened on this computer's loopback (tun1). */
const hostTunnels = new HostTunnels({ ask: askHost, input: (environmentId, tunnelId, data) => envManager.input(environmentId, tunnelId, data) });

const bundledEngine = engineExecutable();
/**
 * This build's engine's build id, as the bundled binary prints it, asked
 * once a run (so once per app version); null for a local or dirty build.
 * An AppImage asks before it starts, for its copy's folder.
 */
const appImageBuildId = bundledEngine && app.isPackaged && process.platform === "linux" && process.env.APPIMAGE ? buildIdOfSync(bundledEngine) : null;
let bundledBuildIdAsked: Promise<string | null> | null = appImageBuildId ? Promise.resolve(appImageBuildId) : null;
const bundledBuildId = () => (bundledBuildIdAsked ??= bundledEngine ? buildIdOf(bundledEngine) : Promise.resolve(null));
const appEngineFolder = engineFolder(app.getVersion(), appImageBuildId);
/** Where this build's engine runs from: out of an AppImage's mount, which goes when the app quits. */
const appEngine = bundledEngine && app.isPackaged ? stableEngine(bundledEngine, dataDir, appEngineFolder) : bundledEngine;
/**
 * The engine started at sign-in (`backgroundService.ts`), for an installed app;
 * CS_BACKGROUND_SERVICE=1 lets a test's app have it, on a stand-in systemctl.
 * An installed one follows this app's engine before the last one's copy is deleted.
 */
const backgroundSpec: ServiceSpec | null =
  appEngine && (app.isPackaged || process.env.CS_BACKGROUND_SERVICE === "1") ? { dataDir, executable: appEngine, appVersion: app.getVersion() } : null;
if (backgroundSpec) refreshService(backgroundSpec, thisHost()).catch((e: Error) => console.warn(`[engine] the background service was not updated: ${e.message}`));
/** A packaged app keeps the engine on its own build; a dev run (or CS_ENGINE_AUTO_UPGRADE=1) leaves it be. */
const keeper = keepEngineCurrent({
  appVersion: app.getVersion(),
  executable: appEngine ?? "",
  dataDir,
  engineFolder: appEngineFolder,
  bundledBuildId,
  // The same engine, now under this version: the bottom bar, the tray and About say so at once.
  relabeled: (version) => {
    setAbout(version);
    status = { ...status, engineVersion: version };
    send({ type: "status", status });
    tray?.refresh();
  },
  replaces: !!appEngine && (app.isPackaged || process.env.CS_ENGINE_AUTO_UPGRADE === "1"),
  ask: async (body) => {
    const connected = engine;
    if (!connected) return { refused: "the engine is not connected" };
    return Effect.runPromise(
      connected.ask(body as Engine.RequestBody, 10_000).pipe(
        Effect.map((reply) => reply as { type: string }),
        Effect.catch((e) => Effect.succeed({ refused: e.reason, code: e.code })),
      ),
    );
  },
  confirmRestart: async (running) => {
    const t = l10n.update;
    const options: Electron.MessageBoxOptions = {
      type: "question",
      message: t.engineTitle,
      detail: t.engineDetail(running),
      buttons: [t.engineApply, t.engineWait],
      defaultId: 1,
      cancelId: 1,
    };
    const { response } = live(mainWindow) ? await dialog.showMessageBox(mainWindow, options) : await dialog.showMessageBox(options);
    return response === 0;
  },
  log: (line) => console.log(`[engine] ${line}`),
  changed: () => publishEngineUpdate(),
});

/** The engine update under way, into the status every window and the tray read, when it changed. */
function publishEngineUpdate(): void {
  const update = keeper.update() ?? undefined;
  if (JSON.stringify(update) === JSON.stringify(status.update)) return;
  status = { ...status, update };
  send({ type: "status", status });
  tray?.refresh();
}

/**
 * The bottom bar's and the tray's engine update. One in place that waits
 * on agents' turns goes now once the operator agrees to stop them: what
 * they sent meanwhile is queued and goes after it. Otherwise as the
 * keeper does it: asked in place, or a restart (asked first while anything runs).
 */
async function updateEngineNow(): Promise<void> {
  const update = keeper.update();
  if (!update) return;
  if (!update.inPlace || !update.waitingOn) return keeper.updateNow();
  const t = l10n.update;
  const options: Electron.MessageBoxOptions = {
    type: "question",
    message: t.engineNowTitle(update.to),
    detail: t.engineNowDetail(update.waitingOn),
    buttons: [t.engineNowApply, t.engineNowWait],
    defaultId: 1,
    cancelId: 1,
  };
  const { response } = live(mainWindow) ? await dialog.showMessageBox(mainWindow, options) : await dialog.showMessageBox(options);
  if (response !== 0) return;
  await keeper.updateNow();
  await stopAllAgents();
}

/** Per-webContents subscriptions for high-frequency events so PTY bytes and
 * streaming chat deltas are only structured-cloned into windows that care. */
const sessionSubs = new Map<string, Set<number>>();
const threadSubs = new Map<string, Set<number>>();
const trackedWebContents = new Set<number>();

function trackWebContents(wc: Electron.WebContents): number {
  const id = wc.id;
  if (!trackedWebContents.has(id)) {
    trackedWebContents.add(id);
    wc.once("destroyed", () => {
      trackedWebContents.delete(id);
      for (const [k, set] of sessionSubs) {
        set.delete(id);
        if (set.size === 0) sessionSubs.delete(k);
      }
      for (const [k, set] of threadSubs) {
        set.delete(id);
        if (set.size === 0) threadSubs.delete(k);
      }
    });
  }
  return id;
}

/** This computer's network addresses as one string, so a change of network shows as a change of it. */
function networkAddresses(): string {
  return Object.values(networkInterfaces())
    .flatMap((list) => list ?? [])
    .filter((a) => !a.internal)
    .map((a) => a.address)
    .sort()
    .join(",");
}

function subscribeMap(map: Map<string, Set<number>>, key: string, wc: Electron.WebContents): void {
  const id = trackWebContents(wc);
  let set = map.get(key);
  if (!set) {
    set = new Set();
    map.set(key, set);
  }
  set.add(id);
}

function unsubscribeMap(map: Map<string, Set<number>>, key: string, wcId: number): void {
  const set = map.get(key);
  if (!set) return;
  set.delete(wcId);
  if (set.size === 0) map.delete(key);
}

/** Sends [event] only to windows in [targets] (or all windows if [targets] is empty), plus the gateway. */
function sendTo(event: BridgeEvent, targets: ReadonlySet<number> | undefined): void {
  const filter = targets && targets.size > 0 ? targets : null;
  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.isDestroyed() && (!filter || filter.has(window.webContents.id))) {
      window.webContents.send(CHANNEL.event, event);
    }
  }
  gateway.broadcast(event);
}

/** Coalesced PTY output per session, flushed on a 12 ms timer. */
const PTY_COALESCE_MS = 12;
const pendingPtyOutput = new Map<string, Buffer[]>();
let ptyFlushTimer: NodeJS.Timeout | null = null;

function flushPtyOutput(): void {
  ptyFlushTimer = null;
  for (const [sessionId, chunks] of pendingPtyOutput) {
    const bytes = chunks.length === 1 ? chunks[0]! : Buffer.concat(chunks);
    sendTo({ type: "output", sessionId, bytes }, sessionSubs.get(sessionId));
  }
  pendingPtyOutput.clear();
}

function queuePtyOutput(sessionId: string, bytes: Buffer): void {
  let list = pendingPtyOutput.get(sessionId);
  if (!list) {
    list = [];
    pendingPtyOutput.set(sessionId, list);
  }
  list.push(bytes);
  if (!ptyFlushTimer) {
    ptyFlushTimer = setTimeout(flushPtyOutput, PTY_COALESCE_MS);
  }
}

/** Every app window and every browser tab hears [event]. */
function send(event: BridgeEvent): void {
  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.isDestroyed()) window.webContents.send(CHANNEL.event, event);
  }
  gateway.broadcast(event);
}

/** View > Open in Browser, the tray's and the palette's: the UI in the default browser; false when it could not. */
async function openInBrowser(): Promise<boolean> {
  try {
    if (!existsSync(join(here, "renderer", "index.html"))) throw new Error("the renderer is not built (npm run build)");
    const address = await gateway.address();
    // A scripted check is handed the address instead of a browser opening on the machine it runs on.
    const handOff = process.env.CS_DESKTOP_GATEWAY_FILE;
    if (handOff) await writeFile(handOff, address, { mode: 0o600 });
    else await shell.openExternal(address);
    return true;
  } catch (error) {
    console.warn(`[gateway] could not open the UI in a browser: ${error instanceof Error ? error.message : String(error)}`);
    return false;
  }
}

/** One of the app's settings as settings.json holds it; undefined when unset or unreadable. */
function storedSetting(key: string): unknown {
  try {
    const all = JSON.parse(readFileSync(join(dataDir, "settings.json"), "utf8")) as Record<string, unknown>;
    return all[key];
  } catch {
    return undefined;
  }
}

const supervisor = Effect.runFork(
  Engine.supervise({
    dataDir,
    executable: appEngine,
    appVersion: app.getVersion(),
    holdStart: () => keeper.upgrading(),
    // Always: a stored agentsBackgroundPriority is ignored.
    backgroundPriority: () => true,
    onEvent: (event) => {
      if (event.type === "output") queuePtyOutput(event.sessionId, event.bytes);
      // A chat's lines are parsed by the engine; the renderer only needs to know to reread.
      else if (event.type === "lines") sendTo({ type: "lines", sessionId: event.sessionId, count: event.lines.length }, sessionSubs.get(event.sessionId));
      else {
        // A sign-in waits in a browser, so the window comes up to ask.
        if ((event.reply.type === "outsideApproval" || event.reply.type === "operatorConfirm") && live(mainWindow)) {
          raiseMainWindow(mainWindow);
        } else if ((event.reply.type === "outsideApproval" || event.reply.type === "operatorConfirm") && event.reply.watched === true) {
          // A paired computer's app shows it too (prompt1): it is left to that app, not refused here.
        } else if (event.reply.type === "outsideApproval") {
          // No window to ask in (macOS keeps running with none): the answer
          // is no at once, rather than a page
          // left waiting out its approval window.
          const requestId = event.reply.requestId;
          void engineRead({ type: "answerOutsideApproval", requestId, level: null } as { type: string }, () => null);
        } else if (event.reply.type === "operatorConfirm") {
          // No window to confirm a land, request or release in: it is a no at once.
          const requestId = event.reply.requestId;
          void engineRead({ type: "answerOperatorConfirm", requestId, approve: false } as { type: string }, () => null);
        } else if (isBrowserControlNotice(event.reply) && !live(mainWindow) && !live(poppedWindows.get(event.reply.threadId))) {
          // No window that would drive this thread's Browser (macOS keeps
          // running with none): say so at once, rather than leave the agent
          // waiting out its timeout for a window that is not there.
          const { workspaceDir, threadId, request } = event.reply;
          const result = {
            requestId: request.requestId,
            status: "unavailable" as const,
            message: NO_WINDOW_FOR_BROWSER,
          };
          void engineRead({ type: "browserControlResult", workspaceDir, threadId, result } as { type: string }, () => null);
        }
        if (event.reply.type === "threadChatUpdate" && typeof (event.reply as { threadId?: unknown }).threadId === "string") {
          const tid = (event.reply as { threadId: string }).threadId;
          sendTo({ type: "notice", reply: event.reply }, threadSubs.get(tid));
        } else {
          send({ type: "notice", reply: event.reply });
          phone.heard(event.reply);
        }
      }
    },
    onState: (state, connected, why) => {
      engine = connected;
      envManager.setLocal(connected, why);
      if (connected) setAbout(connected.welcome.daemonVersion);
      // An engine replacing itself is coming back, not lost.
      const upgrading = state === "lost" && keeper.upgrading();
      status = {
        state: upgrading ? "starting" : state,
        dataDir,
        why: upgrading ? "the engine is updating" : why,
        engineVersion: connected?.welcome.daemonVersion,
        capabilities: connected?.welcome.capabilities,
      };
      keeper.connected(
        connected && {
          daemonVersion: connected.welcome.daemonVersion,
          capabilities: connected.welcome.capabilities,
          pid: connected.welcome.pid,
          buildId: connected.welcome.buildId,
        },
      );
      // Read once the keeper knows the engine connected now.
      status = { ...status, update: keeper.update() ?? undefined, fromSource: !app.isPackaged || undefined };
      send({ type: "status", status });
      tray?.refresh();
    },
  }),
);

function childEnv(): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    // The dev server's address is this window's, not something a terminal's app should load.
    if (value !== undefined && !key.startsWith("ELECTRON_") && key !== "CS_DESKTOP_DEV_URL") env[key] = value;
  }
  env.TERM ??= "xterm-256color";
  env.COLORTERM ??= "truecolor";
  return env;
}

handle(CHANNEL.status, () => status);
handle(CHANNEL.updateEngine, () => updateEngineNow());
handle(CHANNEL.machine, (): Machine => ({
  platform: process.platform,
  home: process.env.HOME ?? process.env.USERPROFILE ?? homedir(),
  shell: process.platform === "win32" ? (process.env.COMSPEC ?? "cmd.exe") : `${process.env.SHELL ?? "/bin/sh"} -l`,
  pid: process.pid,
  version: app.getVersion(),
}));
/**
 * The window a dialog [caller] asked for sits on. A browser tab has none: its
 * dialog opens on its own, the app brought to the front so it is seen, and
 * never as a sheet on a hidden workspace window, which nobody could answer.
 */
function dialogOwner(caller: Caller): BrowserWindow | null {
  if (caller.kind === "window") return windowOf(caller);
  app.focus({ steal: true });
  return null;
}
handle(CHANNEL.pickFolders, async (caller, pick: FolderPick): Promise<string[]> => {
  // A scripted check answers for the dialog, which nothing but a person can.
  if (process.env.CS_DESKTOP_PICK) return process.env.CS_DESKTOP_PICK.split(delimiter);
  const owner = dialogOwner(caller);
  const options: Electron.OpenDialogOptions = {
    title: pick.message,
    message: pick.message,
    buttonLabel: pick.prompt,
    defaultPath: pick.startIn,
    properties: ["openDirectory", "createDirectory", ...(pick.many ? (["multiSelections"] as const) : [])],
  };
  const result = owner ? await dialog.showOpenDialog(owner, options) : await dialog.showOpenDialog(options);
  return result.canceled ? [] : result.filePaths;
});
handle(CHANNEL.pickFiles, async (caller, pick: FilePick): Promise<string[]> => {
  // A scripted check answers for the dialog, which nothing but a person can.
  if (process.env.CS_DESKTOP_PICK_FILES) return process.env.CS_DESKTOP_PICK_FILES.split(delimiter);
  const owner = dialogOwner(caller);
  const options: Electron.OpenDialogOptions = {
    title: pick.message,
    message: pick.message,
    buttonLabel: pick.prompt,
    properties: ["openFile", "multiSelections"],
  };
  const result = owner ? await dialog.showOpenDialog(owner, options) : await dialog.showOpenDialog(options);
  return result.canceled ? [] : result.filePaths;
});
handle(CHANNEL.savePasted, async (_, extension: string, bytes: Uint8Array): Promise<string> => {
  // The engine copies it into the workspace on send; this copy is only the handover.
  const dir = await mkdtemp(join(tmpdir(), "commandslate-pasted-"));
  const file = join(dir, `pasted-${Date.now()}.${extension.replace(/[^a-z0-9]/gi, "") || "png"}`);
  await writeFile(file, bytes);
  return file;
});
handle(CHANNEL.saveDropped, async (_, name: unknown, bytes: unknown): Promise<string> => {
  // A browser tab's dropped file, which has no path there: the engine copies it on send, as a pasted one.
  if (typeof name !== "string" || !(bytes instanceof Uint8Array)) throw new Error("a dropped file is a name and its bytes");
  const dir = await mkdtemp(join(tmpdir(), "commandslate-dropped-"));
  const file = join(dir, safeDropName(name));
  await writeFile(file, bytes);
  return file;
});
handle(CHANNEL.sendToHost, (_, environmentId: unknown, localPath: unknown, target: unknown) => {
  const t = target as HostFileTarget | null;
  if (typeof environmentId !== "string" || typeof localPath !== "string" || !isAbsolute(localPath) || typeof t?.workspaceDir !== "string") {
    return { ok: false, reason: "a file to send is a computer, a path here and a place there" };
  }
  return sendToHost(askHost, environmentId, localPath, t);
});
handle(CHANNEL.copyFromHost, async (caller, environmentId: unknown, source: unknown, how: unknown): Promise<string | null> => {
  const s = source as HostFileSource | null;
  if (typeof environmentId !== "string" || typeof s?.workspaceDir !== "string" || typeof s.repo !== "string" || typeof s.path !== "string") return null;
  const kept = copyPlaceOf(dataDir, environmentId, s);
  if (how !== "save") return copyFromHost(askHost, environmentId, s, kept).catch(() => null);
  const window = windowOf(caller);
  const options = { defaultPath: basename(kept) };
  const picked = window ? await dialog.showSaveDialog(window, options) : await dialog.showSaveDialog(options);
  if (picked.canceled || !picked.filePath) return null;
  return copyFromHost(askHost, environmentId, s, picked.filePath).catch(() => null);
});
handle(CHANNEL.forwardHostPort, (_, environmentId: unknown, port: unknown): Promise<Forwarded> => {
  if (typeof environmentId !== "string" || typeof port !== "number") return Promise.resolve({ ok: false, reason: "a port to open is a computer and its port" });
  return hostTunnels.forward(environmentId, port);
});
handle(CHANNEL.openInBrowser, () => openInBrowser());
handle(CHANNEL.dropPluginFile, (_, workspaceDir: unknown, name: unknown, bytes: unknown) => dropPluginFile(workspaceDir, name, bytes));
handle(CHANNEL.askPermission, async (_, step: SystemPermission): Promise<PermissionAnswer> => {
  if (step === "notifications") {
    if (!Notification.isSupported()) return "declined";
    // macOS asks the first time an app posts one; there is no ask on its own.
    return new Promise((done) => {
      const note = new Notification({ title: app.getName(), body: "Notifications are on.", silent: true });
      note.once("show", () => done("allowed"));
      note.once("failed", () => done("declined"));
      note.show();
      setTimeout(() => done("allowed"), 4000);
    });
  }
  // macOS asks the first time an app reaches the local network: one
  // multicast datagram to the mDNS group is enough, and carries nothing.
  return new Promise((done) => {
    const socket = createSocket({ type: "udp4", reuseAddr: true });
    const finish = (answer: PermissionAnswer) => {
      socket.close();
      done(answer);
    };
    socket.once("error", () => finish("declined"));
    socket.send(Buffer.alloc(12), 5353, "224.0.0.251", (error) => finish(error ? "declined" : "allowed"));
  });
});
handle(CHANNEL.openPermissionSettings, async (_, step: SystemPermission) => {
  if (process.platform !== "darwin") return;
  const pane = step === "notifications" ? "com.apple.preference.notifications" : "com.apple.preference.security?Privacy_LocalNetwork";
  await shell.openExternal(`x-apple.systempreferences:${pane}`);
});
handle(CHANNEL.localNetworkAccess, () => localNetworkAccess());
// Only a directory is opened, so nothing the renderer names is ever run.
handle(CHANNEL.openFolder, async (_, path: string) => {
  if (process.env.CS_DESKTOP_DRIVE || !isAbsolute(path) || !statSync(path, { throwIfNoEntry: false })?.isDirectory()) return;
  await shell.openPath(path);
});
handle(CHANNEL.openInApps, () => openInApps());
// A scripted session opens nothing on the machine it runs on: it is told what would have been.
handle(CHANNEL.openIn, async (_, id: string | null, paths: string[]): Promise<boolean> => {
  if (!process.env.CS_DESKTOP_DRIVE) return openIn(id, paths);
  console.log(`OPEN-IN ${id ?? "default"} ${paths.join(" | ")}`);
  return true;
});
/** Requests that read a host's CLI, given a minute rather than half of one. */
const SLOW_ASKS: ReadonlySet<string> = new Set([
  "hostRepos",
  "writePullRequestText",
  "threadChecks",
  "ciFailures",
  "pullRequests",
  "pullRequestLog",
  "pullRequestComments",
  "pullRequestReview",
  "pullRequestFile",
  "pullRequestViewed",
  "findWorkspaceIcon",
  "prepareMirroredRepos",
  "shipPlan",
  "importableConversations",
  "importConversation",
]);
/** Requests that push, pull or open a request (git over the network and then the host's CLI) or start an added agent that may download itself first: half a minute cuts these short on a slow link. */
const NETWORK_WRITES: ReadonlySet<string> = new Set(["ship", "gitWrite", "prepareThreadMove", "finishThreadMove", "abortThreadMove", "dropMovedThreads", "acpAgentAction", "submitPullRequestReview", "replyPullRequest"]);
/** A thread move's push waits on the operator's confirm card (up to ten minutes) and its import fetches every branch. */
const LONG_ASKS: ReadonlySet<string> = new Set(["cloneRepo", "prepareMirroredRepos", "pushThreadMove", "importThread"]);
handle(CHANNEL.phone, (_, action: PhoneAction) => phone.do(action));
handle(CHANNEL.environments, () => envManager.listStatuses());
handle(CHANNEL.pairEnvironment, (_, code: string, name?: string) => envManager.pairWithCode(code, name));
handle(CHANNEL.renameEnvironment, (_, id: string, name: string) => envManager.rename(id, name));
handle(CHANNEL.removeEnvironment, (_, id: string) => {
  const removed = envManager.remove(id);
  // Its chats' files are no longer this computer's to keep.
  if (removed) {
    hostTunnels.forget(id);
    const failed = (e: unknown) => console.warn(`[environments] could not delete ${id}'s file copies: ${String(e)}`);
    void forgetHostCopies(dataDir, id).catch(failed);
    void forgetHostFiles(dataDir, id).catch(failed);
  }
  return removed;
});
handle(CHANNEL.reconnectEnvironment, (_, id: string) => envManager.reconnect(id));
handle(CHANNEL.nearbyEnvironments, () => envManager.discoverNearby());
handle(CHANNEL.beginNearbyPairing, (_, host: string, port: number) => envManager.beginNearbyPairing(host, port));
handle(CHANNEL.confirmNearbyPairing, (_, pairingId: string, name?: string) => envManager.confirmNearbyPairing(pairingId, name));
handle(CHANNEL.cancelNearbyPairing, (_, pairingId: string) => envManager.cancelNearbyPairing(pairingId));
handle(CHANNEL.sshHosts, () => sshConfigHosts());
handle(CHANNEL.addSshTarget, (_, request: SshTargetRequest, name?: string) =>
  envManager.addSshTarget(
    { destination: String(request?.destination ?? ""), sshPort: Number(request?.sshPort) || undefined, keepRunning: request?.keepRunning === true },
    name,
    (step) => send({ type: "sshTargetStep", step }),
  ),
);
handle(CHANNEL.loginItem, () => loginItem());
handle(CHANNEL.setLoginItem, (_, on: boolean) => setLoginItem(on === true));
handle(CHANNEL.backgroundService, () => (backgroundSpec ? serviceState(backgroundSpec, thisHost()) : { supported: false, on: false }));
handle(CHANNEL.setBackgroundService, (_, on: boolean) => (backgroundSpec ? setService(on === true, backgroundSpec, thisHost()) : { supported: false, on: false }));
handle(CHANNEL.spaceEnvironmentDefaults, () => envManager.spaceDefaults());
handle(CHANNEL.setSpaceEnvironmentDefault, (_, spaceKey: string, environmentId: string) => {
  envManager.setSpaceDefault(spaceKey, environmentId);
});

handle(CHANNEL.ask, async (caller, body: RequestBody, environmentId?: string): Promise<Answer> => {
  const isRemote = !!environmentId && environmentId !== LOCAL_ENV_ID;
  if (!isRemote && !engine) return { ok: false, reason: status.why ?? "the engine is not connected" };
  const sender = caller && "sender" in caller ? caller.sender : undefined;
  if (sender) {
    if (body.type === "watchThread" && typeof body.threadId === "string") {
      subscribeMap(threadSubs, body.threadId, sender);
    } else if (body.type === "unwatchThread" && typeof body.threadId === "string") {
      unsubscribeMap(threadSubs, body.threadId, sender.id);
      // Every window shares this app's one connection to an engine: the watch ends there only when no window still holds it.
      if (threadSubs.has(body.threadId)) return { ok: true, reply: { type: "ok" } as Reply };
    } else if (body.type === "detach" && typeof body.sessionId === "string") {
      unsubscribeMap(sessionSubs, body.sessionId, sender.id);
      if (sessionSubs.has(body.sessionId)) return { ok: true, reply: { type: "ok" } as Reply };
    }
  }
  // Only a local terminal spawn inherits this machine's process env; never send local env secrets over the LAN.
  const full = !isRemote && body.type === "spawn" && !body.env ? { ...body, env: childEnv() } : body;
  const timeoutMs =
    LONG_ASKS.has(body.type)
      ? 900_000
      : NETWORK_WRITES.has(body.type)
        ? 180_000
        : SLOW_ASKS.has(body.type)
          ? 60_000
          : 30_000;
  const answer = await envManager.ask(environmentId, full, timeoutMs);
  if (sender && answer.ok && (answer.reply.type === "attached" || answer.reply.type === "spawned")) {
    const sid = (answer.reply as { sessionId?: unknown }).sessionId;
    if (typeof sid === "string") subscribeMap(sessionSubs, sid, sender);
  }
  return answer;
});
// The menus and the About panel name the app, not its package.
app.setName(channelInfo?.preview ? l10n.appNamePreview : l10n.appName);
/** About: the app's name and version, and the engine's once it answers. */
function setAbout(engineVersion?: string): void {
  const name = channelInfo?.preview ? l10n.appNamePreview : l10n.appName;
  const version = l10n.update.aboutVersion(app.getVersion(), engineVersion);
  // macOS shows applicationVersion with `version` beside it; elsewhere applicationVersion alone.
  app.setAboutPanelOptions(
    process.platform === "darwin"
      ? { applicationName: name, applicationVersion: app.getVersion(), ...(engineVersion && { version: `engine ${engineVersion}` }) }
      : { applicationName: name, applicationVersion: version },
  );
}
setAbout();
// The Electron profile lives in its own folder under the data root, so a run
// on a scratch COMMANDSLATE_DATA_DIR keeps its profile there too. Electron's
// default would be "CommandSlate", which on a case-insensitive disk is the
// "commandslate" data folder itself.
app.setPath("userData", join(dataDir, "electron"));
registerLocalScheme();

/** The workspace window; the others are threads popped out of it. */
let mainWindow: BrowserWindow | null = null;
/** Each popped thread's window, by thread id. */
const poppedWindows = new Map<string, BrowserWindow>();

const live = (window: BrowserWindow | null | undefined): window is BrowserWindow => !!window && !window.isDestroyed();

/** The window up and in front, for a prompt waiting on the operator. */
function raiseMainWindow(window: BrowserWindow): void {
  if (window.isMinimized()) window.restore();
  window.show();
  window.focus();
}

/** The tray icon (the menu bar's on macOS); null before the app is ready, or where it cannot be drawn. */
let tray: AppTray | null = null;
/** Set once the app is really quitting, so the workspace window closes instead of hiding. */
let quitting = false;
/** A close that already asked for a tray host and found none, so it goes through. */
let closingForReal = false;
let toldHidden = false;

/** Brings the workspace window back, opening a new one if it was closed. */
function showWorkspaceWindow(): void {
  if (!live(mainWindow)) return void openWindow();
  for (const other of poppedWindows.values()) if (live(other) && !other.isVisible()) other.showInactive();
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

/**
 * Closing the workspace window hides it into the tray while one is drawn, so
 * the app (and the way back to it) stays; with no tray host it closes as
 * before. Its popped threads hide and return with it.
 */
function closeToTray(window: BrowserWindow, event: Electron.Event): void {
  // macOS keeps an app running with no window, and its Dock icon brings one back: a close there stays a close.
  if (process.platform === "darwin") return;
  if (!tray || quitting || closingForReal || process.env.CS_DESKTOP_SCREENSHOT) return;
  event.preventDefault();
  void trayHostPresent().then((present) => {
    if (!live(window)) return;
    if (!present) {
      closingForReal = true;
      return window.close();
    }
    for (const other of poppedWindows.values()) if (live(other)) other.hide();
    window.hide();
    if (toldHidden || !Notification.isSupported()) return;
    toldHidden = true;
    new Notification({ title: l10n.tray.hiddenTitle, body: l10n.tray.hiddenBody, silent: true }).show();
  });
}

// A packaged app runs once per data root: opening it again brings the window
// back, which is the way in when the tray is hidden or there is none.
if (app.isPackaged && !process.env.CS_DESKTOP_SCREENSHOT && !app.requestSingleInstanceLock()) app.exit(0);
app.on("second-instance", (_event, argv) => {
  if (!app.isReady()) return;
  showWorkspaceWindow();
  // Linux and Windows hand a link to the app as an argument of a second launch.
  const link = argv.find(isAppLink);
  if (link) openAppLink(link);
});

/** A pairing link's code that came before the workspace window could take it. */
let heldPairCode: string | null = null;
/** Hands a held pairing code to the workspace window once its page is up. */
function deliverPairCode(): void {
  if (heldPairCode === null || !app.isReady()) return;
  showWorkspaceWindow();
  if (!live(mainWindow)) return;
  const window = mainWindow;
  const send = () => {
    if (heldPairCode === null || !live(window)) return;
    window.webContents.send(CHANNEL.event, { type: "pairLink", code: heldPairCode } satisfies BridgeEvent);
    heldPairCode = null;
  };
  if (window.webContents.isLoading()) window.webContents.once("did-finish-load", send);
  else send();
}
/**
 * A `commandslate://` link the OS handed this app. A pairing link opens
 * Settings > Environments with its code filled in and never pairs by itself:
 * a link can come from anywhere, so the operator reads which computer it
 * names and presses Pair. Any other link is ignored.
 */
function openAppLink(raw: string): void {
  if (!isAppLink(raw)) return;
  const code = pairingCodeOf(raw);
  if (!code) return;
  heldPairCode = code;
  deliverPairCode();
}
// macOS hands a link over as an event, before the app is ready when the link started it.
app.on("open-url", (event, url) => {
  event.preventDefault();
  openAppLink(url);
});
// The packaged app answers its links; a dev run leaves them to the installed one.
if (app.isPackaged && !process.env.CS_DESKTOP_SCREENSHOT) app.setAsDefaultProtocolClient(APP_LINK_SCHEME);

// A menu item acts on the workspace window: a popped thread's window has no
// thread list, settings or terminal panel of its own. Quick search and the
// palette are the exceptions: they open over the popped window with the
// keyboard, for its thread.
const runMenu = (command: MenuCommand) => {
  const focused = BrowserWindow.getFocusedWindow();
  const forPopped = command.kind === "search" || command.kind === "palette";
  const popped = forPopped && live(focused) && [...poppedWindows.values()].includes(focused) ? focused : null;
  // Repositories > repo opens the Projects hub, which only the workspace window has, so it comes up.
  if (command.kind === "repoSurface") return raiseWorkspaceWindow({ type: "menu", command });
  const window = popped ?? (live(mainWindow) ? mainWindow : BrowserWindow.getAllWindows()[0]);
  if (live(window)) window.webContents.send(CHANNEL.event, { type: "menu", command } satisfies BridgeEvent);
};
// The window with the keyboard is the one pictured; the workspace window, which asks, says so.
handle(CHANNEL.capture, (caller) => {
  const window = BrowserWindow.getFocusedWindow() ?? windowOf(caller);
  return live(window) ? captureWindow(window, dataDir).catch(() => false) : false;
});
// The defaults until the window has read the operator's own from settings.
const defaultKeys = {
  palette: "CmdOrCtrl+K",
  projects: "CmdOrCtrl+P",
  search: "CmdOrCtrl+Shift+Space",
  sourceControl: "CmdOrCtrl+Shift+G",
  explorer: "CmdOrCtrl+Shift+E",
  turnDiffs: "CmdOrCtrl+Shift+D",
  browser: "CmdOrCtrl+Shift+B",
  deckTerminal: "CmdOrCtrl+J",
  capture: "CmdOrCtrl+Shift+2",
};
setOpenInBrowser(() => void openInBrowser());
setAppMenu({ keys: defaultKeys, board: false, workspaces: [], repos: [] }, runMenu);
on(CHANNEL.menu, (caller, state: MenuState) => {
  if (live(mainWindow) && caller.kind === "window" && caller.sender === mainWindow.webContents) setAppMenu(state, runMenu);
});

serveNotices(() => (live(mainWindow) ? mainWindow : null));
serveStarRepo();
serveDiagnostics(dataDir);
serveWindowControls();
serveMenuButton();
serveContextMenu();
serveAppearance();
// A popped window keeps no Diagnostics of its own: the workspace window's page,
// badge and log hold the whole app's.
const toWorkspaceWindow = (event: BridgeEvent) => {
  if (live(mainWindow)) mainWindow.webContents.send(CHANNEL.event, event);
};
/** The updater's failures by message: when one was last recorded, and how many since. */
const updateFailures = new Map<string, { last: number; count: number }>();
on(CHANNEL.relayDiagnostic, (_, entry: RelayedDiagnostic) => toWorkspaceWindow({ type: "diagnostic", entry }));
/** Brings the workspace window up, then hands it [event]. */
const raiseWorkspaceWindow = (event: BridgeEvent) => {
  if (!live(mainWindow)) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
  toWorkspaceWindow(event);
};
on(CHANNEL.showDiagnostics, () => raiseWorkspaceWindow({ type: "showDiagnostics" }));
on(CHANNEL.toWorkspace, (_, command: WorkspaceCommand) => raiseWorkspaceWindow({ type: "menu", command }));
serveVoice(dataDir);
// A result can be a screenshot's megabytes; the engine answers once it has written the pane's file.
serveBrowserDriver(async (body, environmentId) => {
  // A paired computer's agent asked: the answer is its engine's.
  if (environmentId) return void (await envManager.ask(environmentId, body, 30_000));
  const connected = engine;
  if (!connected) return;
  await Effect.runPromise(connected.ask(body, 30_000).pipe(Effect.catch(() => Effect.void)));
});
const promptStash = createPromptStash(dataDir);
void promptStash.sweep().catch(() => undefined);
handle(CHANNEL.promptStash, () => promptStash.list());
handle(CHANNEL.stashPrompt, async (_, draft: unknown) => {
  const kept = await promptStash.keep(draft);
  if (kept.ok) send({ type: "promptStash" });
  return kept;
});
handle(CHANNEL.unstashPrompt, async (_, id: unknown, deleteFiles: unknown) => {
  const gone = await promptStash.remove(String(id), deleteFiles === true);
  if (gone) send({ type: "promptStash" });
  return gone;
});
serveEditableFiles(
  (body) => envManager.ask(undefined, body, 30_000),
  askHost,
  (environmentId) => envManager.listStatuses().find((e) => e.id === environmentId)?.capabilities?.includes("fedit1") ?? false,
);
serveUnsavedEdits();
serveScratchPages(dataDir);
servePlugins(dataDir, send, (event) => {
  if (!live(mainWindow)) return false;
  toWorkspaceWindow(event);
  return true;
});

// The workspace window's thread list, to each popped window, which then reads none of its own.
on(CHANNEL.relayThreads, (caller, list: RelayedThreads) => {
  if (!live(mainWindow) || caller.kind !== "window" || caller.sender !== mainWindow.webContents) return;
  for (const window of poppedWindows.values()) if (live(window)) window.webContents.send(CHANNEL.event, { type: "threads", list } satisfies BridgeEvent);
});
const sendPopped = () => send({ type: "popped", threads: [...poppedWindows.keys()] });
handle(CHANNEL.popped, () => [...poppedWindows.keys()]);
/** Where each popped window was left and whether it was pinned, by workspace and key, so it opens there again. */
const poppedFile = join(dataDir, "popped-windows.json");
type PoppedRecord = Rect & { pinned?: boolean };
/** How many windows' places are kept; the oldest go first. */
const POPPED_KEPT = 200;
let poppedPlaces: Record<string, PoppedRecord> = (() => {
  try {
    const read: unknown = JSON.parse(readFileSync(poppedFile, "utf8"));
    return read && typeof read === "object" ? (read as Record<string, PoppedRecord>) : {};
  } catch {
    return {};
  }
})();
const placeKey = (workspaceDir: string, key: string) => `${workspaceDir}\n${key}`;
function keepPlace(at: string, record: PoppedRecord): void {
  const { [at]: _old, ...rest } = poppedPlaces;
  poppedPlaces = Object.fromEntries([...Object.entries(rest), [at, record] as const].slice(-POPPED_KEPT));
  void writeFile(poppedFile, JSON.stringify(poppedPlaces)).catch(() => undefined);
}

/** A thread's window has room for its chat and a narrow deck; a teammate's is a chat beside the work. */
const POPPED_SIZE = { thread: { width: 900, height: 820 }, teammate: { width: 560, height: 780 } };

handle(CHANNEL.popOut, (_, key: string, workspaceDir: string, at?: ScreenPoint) => popOut(key, workspaceDir, at));
/** Where the pointer is cannot be read on Wayland: the OS keeps it from apps, and window positions read 0,0. */
const wayland = process.platform === "linux" && (process.env.XDG_SESSION_TYPE === "wayland" || !!process.env.WAYLAND_DISPLAY) && app.commandLine.getSwitchValue("ozone-platform") !== "x11";
handle(CHANNEL.dragOut, (caller, key: string, workspaceDir: string, seen?: DragOutSeen) => {
  const from = windowOf(caller);
  if (!from) return false;
  const others = BrowserWindow.getAllWindows().filter((w) => w !== from && live(w) && w.isVisible() && !w.isMinimized());
  const verdict = dragOutVerdict({
    cursor: wayland ? undefined : screen.getCursorScreenPoint(),
    own: wayland ? undefined : from.getBounds(),
    others: others.map((w) => w.getBounds()),
    outsideFor: typeof seen?.outsideFor === "number" && Number.isFinite(seen.outsideFor) ? seen.outsideFor : 0,
  });
  if (!verdict.pop) return false;
  popOut(key, workspaceDir, verdict.at);
  return true;
});
function popOut(key: string, workspaceDir: string, at?: ScreenPoint): void {
  const open = poppedWindows.get(key);
  if (live(open)) {
    if (open.isMinimized()) open.restore();
    open.show();
    return void open.focus();
  }
  const place = placeKey(workspaceDir, key);
  const saved = poppedPlaces[place];
  const fresh = teammateOfKey(key) === null ? POPPED_SIZE.thread : POPPED_SIZE.teammate;
  const pointer = at && Number.isFinite(at.x) && Number.isFinite(at.y) ? at : undefined;
  const bounds = placePopped({
    // A drag says where; the window keeps the size it was last left at.
    size: saved ? { width: saved.width, height: saved.height } : fresh,
    saved: pointer ? undefined : saved,
    at: pointer,
    beside: live(mainWindow) && mainWindow.isVisible() && !mainWindow.isMinimized() ? mainWindow.getBounds() : undefined,
    open: [...poppedWindows.values()].filter(live).length,
    screens: screen.getAllDisplays().map((d) => d.workArea),
  });
  const window = openWindow({ key, workspaceDir, bounds, pinned: saved?.pinned === true });
  poppedWindows.set(key, window);
  window.on("close", () => {
    if (!window.isFullScreen() && !window.isMaximized()) keepPlace(place, { ...window.getNormalBounds(), pinned: window.isAlwaysOnTop() });
    else keepPlace(place, { ...(poppedPlaces[place] ?? window.getNormalBounds()), pinned: window.isAlwaysOnTop() });
  });
  window.on("closed", () => {
    poppedWindows.delete(key);
    sendPopped();
  });
  sendPopped();
}
handle(CHANNEL.putBack, (_, key: string) => {
  const window = poppedWindows.get(key);
  if (live(window)) window.close();
});
handle(CHANNEL.pinWindow, (caller, on?: boolean) => {
  const window = windowOf(caller);
  if (!live(window) || !(([...poppedWindows.values()] as BrowserWindow[]).includes(window))) return false;
  if (typeof on === "boolean") pin(window, on);
  return window.isAlwaysOnTop();
});

/** The least a window may be: room for the chat alone, about a phone's width. */
const WINDOW_FLOOR = 360;

// The page asks for the width its docked panels and the chat need, so the
// window cannot be made so narrow that a panel runs off its edge. Never more
// than the screen it is on; a window already narrower grows to it.
on(CHANNEL.setMinWidth, (caller, width: unknown) => {
  const window = windowOf(caller);
  if (!live(window) || typeof width !== "number" || !Number.isFinite(width)) return;
  const bounds = window.getBounds();
  const screenWidth = screen.getDisplayMatching(bounds).workArea.width;
  const least = Math.min(screenWidth, Math.max(WINDOW_FLOOR, Math.round(width * window.webContents.getZoomFactor())));
  const [, minHeight] = window.getMinimumSize();
  window.setMinimumSize(least, minHeight);
  if (bounds.width < least && !window.isFullScreen() && !window.isMaximized()) window.setBounds({ ...bounds, width: least });
});

/** Keeps [window] above other apps' windows, as a floating panel does, or stops. */
function pin(window: BrowserWindow, on: boolean): void {
  window.setAlwaysOnTop(on, "floating");
}

on(CHANNEL.input, (_, sessionId: string, data: string, environmentId?: string) => {
  envManager.input(environmentId, sessionId, data);
});

/**
 * Opens the workspace window, or, given a thread's or teammate's key, its own
 * window: the same page, told by its address which one it shows.
 */
function openWindow(popped?: { key: string; workspaceDir: string; bounds: Rect; pinned: boolean }): BrowserWindow {
  const mac = process.platform === "darwin";
  const window = new BrowserWindow({
    ...(popped ? popped.bounds : { width: 1440, height: 900 }),
    // Room for the chat alone; the page raises it to fit its docked panels (`setMinWidth`).
    minWidth: WINDOW_FLOOR,
    // A popped chat can be a short strip beside the work; the workspace window needs its panels' height.
    minHeight: popped ? 420 : 560,
    show: false,
    backgroundColor: "#060707",
    // Windows and Linux take the taskbar's icon from the window; macOS from the bundle.
    icon: mac ? undefined : appIcon,
    ...titleBarOptions(),
    webPreferences: {
      preload: join(here, "preload.cjs"),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      // The deck's Browser is a <webview>; what one may be is pinned below.
      webviewTag: true,
    },
  });
  // A page in the Browser gets no preload, no Node and no say over its own
  // privileges, and only a web address loads in it.
  window.webContents.on("will-attach-webview", (event, preferences, params) => {
    delete preferences.preload;
    preferences.nodeIntegration = false;
    preferences.contextIsolation = true;
    preferences.sandbox = true;
    // A page, or a web page file from disk (the operator's pick, or one the engine checked is a thread's own).
    if (!/^https?:/.test(params.src) && !/^file:\/\/[^?#]*\.(html?|xhtml|svg)([?#]|$)/i.test(params.src)) event.preventDefault();
  });
  // A scripted check's window never takes the keyboard from the person at the machine.
  // A handsfree run (CS_DESKTOP_HANDSFREE, the website stills) is not even seen: drawn but see-through, and clicks pass through it.
  window.once("ready-to-show", () => {
    if (process.env.CS_DESKTOP_HANDSFREE) {
      window.setOpacity(0);
      window.setIgnoreMouseEvents(true);
    }
    if (process.env.CS_DESKTOP_SCREENSHOT || process.env.CS_DESKTOP_HANDSFREE) window.showInactive();
    else window.show();
  });
  countWindowDrags(window);
  attachEditContextMenu(window);
  keepFramesLocal(window.webContents);
  // A page whose renderer died (out of memory, a GPU or Chromium crash) leaves the window on its
  // background colour; it loads again, unless it died again within a minute of the last time.
  let lastRevive = 0;
  window.webContents.on("render-process-gone", (_, details) => {
    console.error(`window renderer gone: ${details.reason} (exit ${details.exitCode})`);
    if (details.reason === "clean-exit" || !live(window) || Date.now() - lastRevive < 60_000) return;
    lastRevive = Date.now();
    window.webContents.reload();
  });
  // A link in a chat opens in the operator's browser, never in this window.
  window.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) void shell.openExternal(url);
    return { action: "deny" };
  });
  // `npm run dev` serves the page, and reloads it when a change cannot be patched in.
  // Never an installed app's: one opened from a dev run's terminal inherits the variable.
  const devUrl = app.isPackaged ? undefined : process.env.CS_DESKTOP_DEV_URL;
  window.webContents.on("will-navigate", (event, url) => {
    if (!devUrl || !url.startsWith(devUrl)) event.preventDefault();
  });
  if (popped?.pinned) pin(window, true);
  const mate = popped && teammateOfKey(popped.key);
  const search = popped ? new URLSearchParams({ ...(mate ? { teammate: mate } : { popped: popped.key }), workspace: popped.workspaceDir }).toString() : "";
  // The workspace window opens on the splash (`#splash` in the page); a popped one goes straight to its chat.
  const hash = popped ? "" : "splash";
  if (devUrl) void window.loadURL(`${devUrl}${search && `?${search}`}${hash && `#${hash}`}`);
  else void window.loadFile(join(here, "renderer/index.html"), { search, hash });
  // A scripted check drives the page, asks for a picture of the window and quits.
  const shot = process.env.CS_DESKTOP_SCREENSHOT;
  if (shot && popped) {
    // A popped window in a scripted check is pictured beside the main one's.
    setTimeout(async () => {
      if (!live(window)) return;
      const image = await window.webContents.capturePage();
      const { writeFileSync } = await import("node:fs");
      writeFileSync(shot.replace(/\.png$/, "-popped.png"), image.toPNG());
    }, 5000);
  }
  // After the tray, which only hides the window: its edits stay.
  const askFirst = (event: Electron.Event) => {
    if (event.defaultPrevented || quitting || !holdsEdits(window)) return;
    event.preventDefault();
    void mayDropEdits(window).then((may) => may && live(window) && window.close());
  };
  if (popped) {
    window.on("close", askFirst);
    return window;
  }
  mainWindow = window;
  window.on("close", (event) => closeToTray(window, event));
  window.on("close", askFirst);
  // Closing the workspace window closes the threads popped out of it.
  window.on("closed", () => {
    for (const other of poppedWindows.values()) if (live(other)) other.close();
  });
  if (shot) {
    const wait = Number(process.env.CS_DESKTOP_SCREENSHOT_AFTER_MS ?? 4000);
    const drive = process.env.CS_DESKTOP_DRIVE;
    // The script may answer with mouse events, which arrive as real input.
    const run = async () => {
      const events: unknown = await window.webContents.executeJavaScript(drive ?? "", true);
      if (!Array.isArray(events)) return;
      for (const event of events as Electron.MouseInputEvent[]) {
        window.webContents.sendInputEvent(event);
        await new Promise((done) => setTimeout(done, 40));
      }
    };
    if (drive) setTimeout(() => void run().catch(console.error), 1500);
    setTimeout(async () => {
      const image = await window.webContents.capturePage();
      const { writeFileSync } = await import("node:fs");
      writeFileSync(shot, image.toPNG());
      app.quit();
    }, wait);
  }
  return window;
}

// A Browser page gets its own right-click menu. One that asks for a new window
// gets it in the same page: the deck has one, and a pop-up would be a window
// nothing here manages.
app.on("web-contents-created", (_, contents) => {
  if (contents.getType() !== "webview") return;
  attachWebviewContextMenu(contents);
  // Chromium's default 8px body margin shows as a gap round a page whose own styles have not
  // landed yet (a dev server injecting its CSS by script) or never set one. The reset is a user
  // stylesheet, so any margin the page sets wins over it. Each document needs its own, as early
  // as it commits; dom-ready again in case that was too soon.
  const reset = () => void contents.insertCSS("html, body { margin: 0; }", { cssOrigin: "user" }).catch(() => undefined);
  contents.on("did-navigate", reset);
  contents.on("dom-ready", reset);
  contents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) void contents.loadURL(url);
    return { action: "deny" };
  });
});

/** The mark at runtime: a packaged app carries it in its bundle, but a dev run is Electron's own app. */
const appIcon = join(app.getAppPath(), "assets", process.platform === "darwin" ? "icon-macos.png" : "icon.png");

// Windows groups the taskbar and names notifications by this id; the packaged
// one is electron-builder's appId, which its installer's shortcut carries. A
// dev run takes an id of its own: under electron.exe's path the taskbar
// draws Electron's icon, not the window's.
if (process.platform === "win32") app.setAppUserModelId(app.isPackaged && channelInfo ? channelInfo.appId : "ai.commandslate.desktop.dev");

// Stop compositing and release GPU frame buffers when a window is hidden or
// occluded on macOS so covered windows do not keep submitting Metal passes.
{
  const extra = process.platform === "darwin"
    ? ["NotifyCompositorOfWindowVisibilityOnMacOs", "VizBufferQueueDiscardOnVisibilityChange"]
    : ["VizBufferQueueDiscardOnVisibilityChange"];
  const existing = app.commandLine.getSwitchValue("enable-features");
  const merged = existing ? `${existing},${extra.join(",")}` : extra.join(",");
  app.commandLine.appendSwitch("enable-features", merged);
}

app.whenReady().then(() => {
  if (process.platform === "darwin" && !app.isPackaged && existsSync(appIcon)) app.dock?.setIcon(appIcon);
  // A handsfree run keeps out of the Dock and the app switcher too.
  if (process.env.CS_DESKTOP_HANDSFREE) app.dock?.hide();
  keepPluginMediaAnonymous(session.defaultSession);
  limitBrowserPermissions(session.fromPartition("persist:browser"));
  serveLocalFiles(dataDir, async (environmentId, path, unlessStamp) => {
    const answer = await envManager.ask(environmentId, { type: "readShownFile", path, unlessStamp }, 60_000);
    if (!answer.ok || answer.reply.type !== "shownFileData") return null;
    const { base64, stamp, unchanged } = answer.reply;
    return { bytes: Buffer.from(base64, "base64"), stamp, unchanged: unchanged === true };
  });
  envManager.startAll();
  phone.start();
  // Asleep, the hosts' sockets died quietly and their backoff grew long: woken, each is tried at once.
  powerMonitor.on("resume", () => void envManager.wake());
  powerMonitor.on("unlock-screen", () => void envManager.wake());
  // A new network (another Wi-Fi, a VPN up or down) is the same: Electron says nothing of it, so its addresses are watched.
  let addresses = networkAddresses();
  setInterval(() => {
    const now = networkAddresses();
    if (now === addresses) return;
    addresses = now;
    void envManager.wake();
  }, 10_000).unref();
  // The copies of other computers' files: those of computers no longer paired, and those unused a month, go.
  const sweepCopies = () => void sweepHostCopies(dataDir, envManager.listStatuses().map((e) => e.id));
  sweepCopies();
  setInterval(sweepCopies, 24 * 60 * 60 * 1000).unref();
  openWindow();
  // A link that started the app: an argument on Linux and Windows, held from `open-url` on macOS.
  const startedBy = process.argv.find(isAppLink);
  if (startedBy) openAppLink(startedBy);
  else deliverPairCode();
  tray = startTray({
    // macOS's menu bar takes a template image (black on clear, tinted by the bar); the others the full-colour mark.
    icon: process.platform === "darwin" ? join(app.getAppPath(), "assets", "trayTemplate.png") : appIcon,
    status: () => status,
    runningAgents: async () => (await runningAgents())?.length ?? null,
    show: showWorkspaceWindow,
    openInBrowser: () => void openInBrowser(),
    stopAgents: stopAllAgents,
    appVersion: app.getVersion(),
    engineBehind: () => keeper.behind(),
    engineUpdate: () => keeper.update(),
    updateEngine: updateEngineNow,
  });
  startUpdates({
    mayLeave: () => mayDropEdits(),
    // On unless switched off.
    installAtStart: storedSetting("autoUpdateOnStart") !== false,
    keepsSessions: () => storedSetting("sessionDaemon") !== false,
    runningSessions,
    // The switch in Settings > About.
    wantsEarlyBuilds: async () => storedSetting("earlyBuilds") === true,
    announce: (version) => send({ type: "update", version }),
    engineBuildId: () => engine?.welcome.buildId ?? null,
    progress: (download) => send({ type: "updateDownload", download }),
    // Offline, every check fails: one entry an hour, counting the ones held back.
    record: (message, error) => {
      const now = Date.now();
      const held = updateFailures.get(message);
      if (held && now - held.last < 3_600_000) return void held.count++;
      updateFailures.set(message, { last: now, count: 0 });
      const entry = { area: "update", message, error: error.message, stack: error.stack, context: {}, suppressed: held?.count ?? 0 };
      toWorkspaceWindow({ type: "diagnostic", entry });
    },
  });
  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) openWindow();
  });
});
app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});
/** One read of the engine for the main process's own use; null when it is not there or refuses. */
async function engineRead<T>(body: { type: string }, pick: (reply: Reply) => T | null): Promise<T | null> {
  const connected = engine;
  if (!connected) return null;
  const reply = await Effect.runPromise(connected.ask(body as Engine.RequestBody, 5_000).pipe(Effect.catch(() => Effect.succeed(null))));
  return reply ? pick(reply) : null;
}

/** How many sessions the engine has running; null when it cannot be asked. */
function runningSessions(): Promise<number | null> {
  return engineRead({ type: "list" }, (r) => (r.type === "sessions" ? r.sessions.filter((s: { running: boolean }) => s.running).length : null));
}

type Listed = { sessionId: string; running: boolean; kind: string };

/** The agents running in the engine: its pipe sessions, not its terminals and runs; null when it cannot be asked. */
function runningAgents(): Promise<string[] | null> {
  return engineRead({ type: "list" }, (r) => (r.type === "sessions" ? (r.sessions as Listed[]).filter((s) => s.running && s.kind === "pipe").map((s) => s.sessionId) : null));
}

/** The tray's Stop all agents: each agent's turn ends, as a thread's Stop does; terminals and runs keep running. */
async function stopAllAgents(): Promise<void> {
  const connected = engine;
  const agents = await runningAgents();
  if (!connected || !agents) return;
  for (const sessionId of agents) {
    await Effect.runPromise(connected.ask({ type: "kill", sessionId } as Engine.RequestBody, 5_000).pipe(Effect.catch(() => Effect.void)));
  }
}

/**
 * Settings > Agents' "Keep agents running when CommandSlate is closed",
 * off: quitting ends the engine and every session in it, so no agent
 * outlives the app.
 */
async function endAgents(): Promise<void> {
  const connected = engine;
  if (!connected) return;
  await Effect.runPromise(connected.ask({ type: "shutdown" } as Engine.RequestBody, 5_000).pipe(Effect.catch(() => Effect.void)));
}

let ending = false;
app.on("before-quit", (event) => {
  // Asked before the agents are ended, so staying leaves everything as it was.
  if (holdsEdits()) {
    event.preventDefault();
    return void mayDropEdits().then((may) => may && app.quit());
  }
  quitting = true;
  if (ending || storedSetting("sessionDaemon") !== false || !engine) return;
  event.preventDefault();
  ending = true;
  void endAgents().finally(() => app.quit());
});
app.on("will-quit", () => {
  envManager.stopAll();
  hostTunnels.closeAll();
  void gateway.stop();
  phone.quit();
  Effect.runFork(Fiber.interrupt(supervisor));
});
