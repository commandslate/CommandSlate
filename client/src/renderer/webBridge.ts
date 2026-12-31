// The bridge in a browser tab: the same `Bridge` the app's preload gives a
// window, carried over the gateway's WebSocket (`main/gateway/`,
// `shared/gatewayProtocol.ts`) instead of Electron's IPC. `bridgeSetup.ts`
// puts it on `window.commandslate` when the page is not in an app window.
//
// A tab has no Electron: a dropped file has no path (its bytes are uploaded),
// a notification is the browser's own, and what only an app window does
// (`BROWSER_TAB_CAPABILITIES`) is hidden by the UI and answered with a quiet
// "no" by the gateway.
import { VOICE_CALL_UNAVAILABLE } from "../shared/voiceCall.ts";
import { BROWSER_TAB_CAPABILITIES, CHANNEL, type Bridge, type BridgeEvent, type EngineStatus, type ShownRead, type SystemNotice } from "../shared/bridge.ts";
import {
  decodeMessage,
  decodeOutput,
  encodeMessage,
  GATEWAY_PROTOCOL,
  LOCAL_FILE_PATH,
  SOCKET_PATH,
  TOKEN_PROTOCOL_PREFIX,
  type GatewayHello,
  type GatewayMessage,
} from "../shared/gatewayProtocol.ts";

/** What the web bridge needs from the page, so a test can hand it stand-ins. */
export type WebBridgeHost = {
  /** The gateway's origin, `http://127.0.0.1:<port>`. */
  origin: string;
  /** This run's token; null when the tab was opened without one. */
  token: string | null;
  /** Opens the socket (the browser's WebSocket). */
  connect: (url: string, protocols: string[]) => WebSocketLike;
  /** Whether this tab has the keyboard. */
  focused: () => boolean;
  /** Shows a notification through the browser; null when it may not. */
  notify?: (notice: SystemNotice, clicked: () => void) => Promise<{ close(): void } | null>;
  /** Waits [ms] before trying the socket again. */
  later?: (run: () => void, ms: number) => void;
};

/** As much of a WebSocket as the bridge uses. */
export type WebSocketLike = {
  binaryType: string;
  readyState: number;
  send(data: string): void;
  close(): void;
  onopen: ((event: unknown) => void) | null;
  onmessage: ((event: { data: unknown }) => void) | null;
  onclose: ((event: { code?: number }) => void) | null;
  onerror: ((event: unknown) => void) | null;
};

const OPEN = 1;
/** How many times in a row a socket may fail to open before the tab stops trying: the app was closed, so its token is gone. */
const MAX_RETRIES = 8;

/** Why the tab is not connected, shown where the app shows a lost engine. */
const WHY = {
  noToken: "This page was opened without its key. Open it again from CommandSlate (View > Open in Browser).",
  closed: "CommandSlate is not running, or was restarted. Open the page again from the app (View > Open in Browser).",
  reconnecting: "The connection to CommandSlate dropped; reconnecting.",
};

export function createWebBridge(host: WebBridgeHost): Bridge {
  const listeners = new Set<(event: BridgeEvent) => void>();
  const pending = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void }>();
  /** Calls made before the socket said hello; sent once it has. */
  let queued: string[] = [];
  let socket: WebSocketLike | null = null;
  let hello: GatewayHello | null = null;
  let lastId = 0;
  let failures = 0;
  let lost: EngineStatus | null = host.token ? null : { state: "lost", dataDir: "", why: WHY.noToken };
  const later = host.later ?? ((run, ms) => void setTimeout(run, ms));

  const emit = (event: BridgeEvent) => {
    for (const listener of listeners) listener(event);
  };

  const connect = () => {
    if (!host.token) return;
    const url = `${host.origin.replace(/^http/, "ws")}${SOCKET_PATH}`;
    const ws = host.connect(url, [GATEWAY_PROTOCOL, `${TOKEN_PROTOCOL_PREFIX}${host.token}`]);
    socket = ws;
    ws.binaryType = "arraybuffer";
    ws.onmessage = ({ data }) => {
      if (data instanceof ArrayBuffer || data instanceof Uint8Array) {
        const event = decodeOutput(data instanceof Uint8Array ? data : new Uint8Array(data));
        if (event) emit(event);
        return;
      }
      if (typeof data !== "string") return;
      let message: GatewayMessage;
      try {
        message = decodeMessage(data) as GatewayMessage;
      } catch {
        return;
      }
      if ("hello" in message) {
        hello = message.hello;
        failures = 0;
        const wasLost = lost !== null;
        lost = null;
        for (const text of queued) ws.send(text);
        queued = [];
        // Back after a drop: the page rereads as it does when the engine comes back.
        if (wasLost) void call<EngineStatus>(CHANNEL.status).then((status) => emit({ type: "status", status }), () => undefined);
      } else if ("event" in message) emit(message.event);
      else if ("id" in message) {
        const waiting = pending.get(message.id);
        if (!waiting) return;
        pending.delete(message.id);
        if (message.ok) waiting.resolve(message.value);
        else waiting.reject(new Error(message.error));
      }
    };
    ws.onclose = () => {
      if (socket !== ws) return;
      socket = null;
      hello = null;
      for (const waiting of pending.values()) waiting.reject(new Error("the connection to CommandSlate closed"));
      pending.clear();
      failures += 1;
      const giveUp = failures > MAX_RETRIES;
      lost = { state: giveUp ? "lost" : "starting", dataDir: "", why: giveUp ? WHY.closed : WHY.reconnecting };
      emit({ type: "status", status: lost });
      if (!giveUp) later(connect, Math.min(500 * 2 ** (failures - 1), 8000));
    };
    ws.onerror = () => undefined;
  };

  function send(text: string): void {
    if (socket && socket.readyState === OPEN && hello) socket.send(text);
    else queued.push(text);
  }

  function call<T>(channel: string, ...args: unknown[]): Promise<T> {
    if (lost?.why === WHY.noToken || lost?.why === WHY.closed) return Promise.reject(new Error(lost.why));
    const id = ++lastId;
    return new Promise<T>((resolve, reject) => {
      pending.set(id, { resolve: resolve as (value: unknown) => void, reject });
      send(encodeMessage({ id, ch: channel, args }));
    });
  }

  function fire(channel: string, ...args: unknown[]): void {
    if (lost?.why === WHY.noToken || lost?.why === WHY.closed) return;
    send(encodeMessage({ ch: channel, args }));
  }

  /** A `cs-file:` address as this tab loads it: the gateway's, under the key it said. */
  const localUrl = (address: string): string => {
    const match = /^cs-file:\/\/(.*)$/.exec(address);
    if (!match || !hello) return address;
    return `${host.origin}${LOCAL_FILE_PATH}${hello.fileKey}/${match[1]}`;
  };
  const localOrNull = (address: string | null) => (address === null ? null : localUrl(address));

  /** Notifications this tab is showing, by the id they were posted under. */
  const shown = new Map<string, { close(): void }>();

  const bridge: Bridge = {
    capabilities: BROWSER_TAB_CAPABILITIES,
    localUrl,
    openInBrowser: () => call(CHANNEL.openInBrowser),
    saveDropped: (name, bytes) => call(CHANNEL.saveDropped, name, bytes),
    status: () => (lost ? Promise.resolve(lost) : call(CHANNEL.status)),
    machine: () => call(CHANNEL.machine),
    pickFolders: (pick) => call(CHANNEL.pickFolders, pick),
    pickFiles: (pick) => call(CHANNEL.pickFiles, pick),
    // A browser gives a dropped file no path; `fileOnDisk` uploads its bytes instead.
    pathOf: () => "",
    savePasted: (extension, bytes) => call(CHANNEL.savePasted, extension, bytes),
    dropPluginFile: (workspaceDir, name, bytes) => call(CHANNEL.dropPluginFile, workspaceDir, name, bytes),
    askPermission: (step) => call(CHANNEL.askPermission, step),
    openPermissionSettings: (step) => call(CHANNEL.openPermissionSettings, step),
    localNetworkAccess: () => call(CHANNEL.localNetworkAccess),
    openFolder: (path) => call(CHANNEL.openFolder, path),
    openInApps: () => call(CHANNEL.openInApps),
    openIn: (app, paths) => call(CHANNEL.openIn, app, paths),
    ask: (body, environmentId) => (environmentId !== undefined ? call(CHANNEL.ask, body, environmentId) : call(CHANNEL.ask, body)),
    input: (sessionId, data, environmentId) =>
      environmentId !== undefined ? fire(CHANNEL.input, sessionId, data, environmentId) : fire(CHANNEL.input, sessionId, data),
    environments: () => call(CHANNEL.environments),
    pairEnvironment: (code, name) => call(CHANNEL.pairEnvironment, code, name),
    renameEnvironment: (id, name) => call(CHANNEL.renameEnvironment, id, name),
    removeEnvironment: (id) => call(CHANNEL.removeEnvironment, id),
    reconnectEnvironment: (id) => call(CHANNEL.reconnectEnvironment, id),
    nearbyEnvironments: () => call(CHANNEL.nearbyEnvironments),
    beginNearbyPairing: (host, port) => call(CHANNEL.beginNearbyPairing, host, port),
    confirmNearbyPairing: (pairingId, name) => call(CHANNEL.confirmNearbyPairing, pairingId, name),
    cancelNearbyPairing: (pairingId) => call(CHANNEL.cancelNearbyPairing, pairingId),
    sshHosts: () => call(CHANNEL.sshHosts),
    addSshTarget: (request, name) => call(CHANNEL.addSshTarget, request, name),
    phone: () => call(CHANNEL.phone),
    loginItem: () => call(CHANNEL.loginItem),
    setLoginItem: (on) => call(CHANNEL.setLoginItem, on),
    backgroundService: () => call(CHANNEL.backgroundService),
    setBackgroundService: (on) => call(CHANNEL.setBackgroundService, on),
    spaceEnvironmentDefaults: () => call(CHANNEL.spaceEnvironmentDefaults),
    setSpaceEnvironmentDefault: (spaceKey, environmentId) => call(CHANNEL.setSpaceEnvironmentDefault, spaceKey, environmentId),
    menu: () => undefined,
    capture: async () => false,
    promptStash: () => call(CHANNEL.promptStash),
    stashPrompt: (draft) => call(CHANNEL.stashPrompt, draft),
    unstashPrompt: (id, deleteFiles) => call(CHANNEL.unstashPrompt, id, deleteFiles),
    readEditable: (source, known) => call(CHANNEL.readEditable, source, known),
    saveEditable: (source, text, expect, format) => call(CHANNEL.saveEditable, source, text, expect, format),
    // A tab asks for itself as it closes (explorer/_lib/edits.ts).
    unsavedEdits: () => undefined,
    readShown: async (path, environmentId) => {
      const read = await call<ShownRead>(CHANNEL.readShown, path, environmentId);
      return read.kind === "url" ? { kind: "url", url: localUrl(read.url) } : read;
    },
    openShown: (path, environmentId) => call(CHANNEL.openShown, path, environmentId),
    saveShownCopy: (path, environmentId) => call(CHANNEL.saveShownCopy, path, environmentId),
    sendToHost: (environmentId, localPath, target) => call(CHANNEL.sendToHost, environmentId, localPath, target),
    copyFromHost: (environmentId, source, how) => call(CHANNEL.copyFromHost, environmentId, source, how),
    // A port opened on the desktop's loopback is no use to a tab on another device.
    forwardHostPort: async () => ({ ok: false, reason: "only the desktop app opens another computer's ports" }),
    scratchPage: (workspaceDir, teammateId, path) => call(CHANNEL.scratchPage, workspaceDir, teammateId, path),
    popOut: async () => undefined,
    dragOut: async () => false,
    putBack: async () => undefined,
    popped: () => call(CHANNEL.popped),
    pinWindow: async () => false,
    // A tab's size is the browser's.
    setMinWidth: () => undefined,
    starRepo: async () => false,
    ghStarStatus: async () => "none",
    postNotice: async (notice) => {
      if (!host.notify) return false;
      shown.get(notice.id)?.close();
      const note = await host.notify(notice, () => {
        shown.delete(notice.id);
        if (notice.target) emit({ type: "noticeClicked", target: notice.target });
      });
      if (!note) return false;
      shown.set(notice.id, note);
      return true;
    },
    clearNotices: (ids) => {
      for (const id of ids ?? [...shown.keys()]) {
        shown.get(id)?.close();
        shown.delete(id);
      }
    },
    setBadge: () => undefined,
    requestAttention: () => undefined,
    appFocused: async () => host.focused(),
    appendDiagnostic: (text) => fire(CHANNEL.appendDiagnostic, text),
    relayDiagnostic: () => undefined,
    relayThreads: () => undefined,
    showDiagnostics: () => undefined,
    toWorkspace: () => undefined,
    revealDiagnosticsLog: () => call(CHANNEL.revealDiagnosticsLog),
    windowDrags: async () => 0,
    windowControls: () => undefined,
    // A tab's theme is the browser's business; the app's menus follow its own windows.
    nativeAppearance: () => undefined,
    // A tab is scaled by its browser's own zoom, and has no window buttons.
    interfaceScale: async () => null,
    windowButton: () => undefined,
    // A tab keeps the page's own menus (capabilities.nativeMenus is off), so this is never asked.
    showContextMenu: async () => null,
    popupMenu: () => undefined,
    pendingUpdate: async () => null,
    installUpdate: () => undefined,
    updateEngine: async () => undefined,
    voiceProbe: () => call(CHANNEL.voiceProbe),
    voiceSynth: async () => ({ state: "failed" }),
    voiceInterrupt: () => undefined,
    voiceDownload: async () => "Voice is not available in a browser tab.",
    voiceCancelDownload: () => undefined,
    whisperWarm: async () => false,
    whisperTranscribe: async () => ({ error: "Dictation is not available in a browser tab." }),
    appleSpeechTranscribe: async () => ({ error: "Dictation is not available in a browser tab." }),
    ttsLog: () => undefined,
    micAccess: async () => false,
    voiceCallJoin: async () => ({ state: "notSetUp" }),
    voiceCallLeave: () => undefined,
    voiceCallStatus: async () => VOICE_CALL_UNAVAILABLE,
    voiceCallConfigure: async () => VOICE_CALL_UNAVAILABLE,
    voiceCallKey: async () => VOICE_CALL_UNAVAILABLE,
    voiceCallSignIn: async () => VOICE_CALL_UNAVAILABLE,
    voiceCallRetry: async () => VOICE_CALL_UNAVAILABLE,
    voiceCallRemove: async () => VOICE_CALL_UNAVAILABLE,
    openSoundSettings: async () => false,
    browserControl: (job) => Promise.reject(new Error(`a browser tab does not drive the Browser (${job.request.requestId})`)),
    browserAgentStop: () => undefined,
    browserViewportFit: () => undefined,
    browserCopyScreenshot: async () => false,
    browserPick: async () => null,
    browserPickEnd: () => undefined,
    browserClearData: async () => undefined,
    browserImportCookies: async () => null,
    browserActivity: () => call(CHANNEL.browserActivity),
    plugins: () => call(CHANNEL.plugins),
    installPlugin: (source) => call(CHANNEL.installPlugin, source),
    installPluginFromGit: (url, ref) => call(CHANNEL.installPluginFromGit, url, ref),
    updatePluginFromGit: (id) => call(CHANNEL.updatePluginFromGit, id),
    publishPluginToGit: (id, url, ref) => call(CHANNEL.publishPluginToGit, id, url, ref),
    setPluginFollow: (id, on) => call(CHANNEL.setPluginFollow, id, on),
    checkoutPluginRepo: (id, parent) => call(CHANNEL.checkoutPluginRepo, id, parent),
    removePlugin: (id) => call(CHANNEL.removePlugin, id),
    setPluginEnabled: (id, on) => call(CHANNEL.setPluginEnabled, id, on),
    removedBundledPlugins: () => call(CHANNEL.removedBundledPlugins),
    restoreBundledPlugins: () => call(CHANNEL.restoreBundledPlugins),
    stagePluginDocument: async (id, html) => localOrNull(await call<string | null>(CHANNEL.stagePluginDocument, id, html)),
    stageChartDocument: async (html) => localOrNull(await call<string | null>(CHANNEL.stageChartDocument, html)),
    stageCanvasDocument: async (html) => localOrNull(await call<string | null>(CHANNEL.stageCanvasDocument, html)),
    pluginHost: (id, hostCall) => call(CHANNEL.pluginHost, id, hostCall),
    // Only the workspace window answers an agent's call on a plugin's tool.
    answerPluginTool: async () => undefined,
    readPickedImage: (path) => call(CHANNEL.readPickedImage, path),
    workspaceRepos: (root, folders) => call(CHANNEL.workspaceRepos, root, folders),
    onEvent: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };

  connect();
  return bridge;
}

/**
 * The tab's token: in the address's fragment the first time (then taken out
 * of the address bar), and kept for this tab only, so a reload still connects.
 */
export function takeToken(location: Pick<Location, "hash" | "pathname" | "search">, storage: Pick<Storage, "getItem" | "setItem">, replace: (url: string) => void): string | null {
  const given = /^#([0-9a-f]{64})$/.exec(location.hash)?.[1];
  if (given) {
    storage.setItem("cs.gatewayToken", given);
    replace(`${location.pathname}${location.search}`);
    return given;
  }
  return storage.getItem("cs.gatewayToken");
}

/** The browser's own notification, asked for the first time one is posted. */
export async function browserNotify(notice: SystemNotice, clicked: () => void): Promise<{ close(): void } | null> {
  if (typeof Notification === "undefined") return null;
  if (Notification.permission === "default") await Notification.requestPermission().catch(() => "denied");
  if (Notification.permission !== "granted") return null;
  const note = new Notification(notice.title, { body: notice.body, tag: notice.id, silent: !notice.sound });
  note.onclick = () => {
    window.focus();
    note.close();
    clicked();
  };
  if (notice.clearAfterMs > 0) setTimeout(() => note.close(), notice.clearAfterMs);
  return note;
}
