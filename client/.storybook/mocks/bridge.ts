// A stand-in for the preload bridge: no engine, no main process. Every call
// shows in the Actions panel; what a story does not answer stays inert, so a
// component waits rather than meeting an error the app would never show it.
import { action } from "storybook/actions";

import type { Reply } from "../../src/engine/wire.ts";
import { APP_WINDOW_CAPABILITIES, type Answer, type Bridge, type BridgeEvent, type EngineStatus, type Machine, type RequestBody, type ShownRead } from "../../src/shared/bridge.ts";
import { IDLE_ACTIVITY } from "../../src/shared/browserControl.ts";
import { VOICE_CALL_UNAVAILABLE } from "../../src/shared/voiceCall.ts";

type RequestType = RequestBody["type"];
type BodyOf<K extends RequestType> = Extract<RequestBody, { type: K }>;

/** What one request answers: a reply (sent as `ok: true`), a whole Answer, or undefined to stay pending. */
type AskResult = Reply | Answer | undefined;
export type AskHandler<K extends RequestType = RequestType> = (body: BodyOf<K>) => AskResult | Promise<AskResult>;

/**
 * A story's bridge, as `parameters.bridge` gives it: engine answers by
 * request type, and any bridge method replaced whole.
 */
export type BridgeMock = {
  ask?: { [K in RequestType]?: AskHandler<K> };
  methods?: Partial<Bridge>;
};

export const SAMPLE_STATUS: EngineStatus = { state: "ready", dataDir: "/Users/sample/.commandslate", engineVersion: "0.0.0", capabilities: [] };
export const SAMPLE_MACHINE: Machine = { platform: "darwin", home: "/Users/sample", shell: "/bin/zsh", pid: 1, version: "0.0.0" };

let current: BridgeMock = {};
const listeners = new Set<(event: BridgeEvent) => void>();
const log = action("bridge");

/** Never settles: the answer an engine that is not there gives. */
const pending = <T>(): Promise<T> => new Promise<T>(() => {});

const isAnswer = (result: Reply | Answer): result is Answer => "ok" in result && typeof result.ok === "boolean";

async function ask(body: RequestBody): Promise<Answer> {
  log("ask", body);
  const handler = current.ask?.[body.type] as AskHandler | undefined;
  const result = handler ? await handler(body) : undefined;
  if (result === undefined) return pending();
  return isAnswer(result) ? result : { ok: true, reply: result };
}

/** Each method logs, then defers to the story's replacement or the inert default. */
function method<K extends keyof Bridge>(name: K, fallback: Bridge[K]): Bridge[K] {
  const call = (...args: unknown[]) => {
    log(name, ...args);
    const chosen = (current.methods?.[name] ?? fallback) as (...a: unknown[]) => unknown;
    return chosen(...args);
  };
  return call as Bridge[K];
}

export const fakeBridge: Bridge = {
  capabilities: APP_WINDOW_CAPABILITIES,
  localUrl: (address) => address,
  openInBrowser: method("openInBrowser", async () => true),
  saveDropped: method("saveDropped", async (name) => `/Users/sample/${name}`),
  status: method("status", async () => SAMPLE_STATUS),
  machine: method("machine", async () => SAMPLE_MACHINE),
  pickFolders: method("pickFolders", async () => []),
  pickFiles: method("pickFiles", async () => []),
  pathOf: method("pathOf", () => ""),
  savePasted: method("savePasted", async (extension) => `/Users/sample/pasted.${extension}`),
  dropPluginFile: method("dropPluginFile", async (_workspaceDir, name) => name),
  askPermission: method("askPermission", async () => "allowed"),
  openPermissionSettings: method("openPermissionSettings", async () => {}),
  localNetworkAccess: method("localNetworkAccess", async () => "allowed" as const),
  openFolder: method("openFolder", async () => {}),
  openInApps: method("openInApps", async () => []),
  openIn: method("openIn", async () => false),
  ask: (body) => ask(body),
  input: method("input", () => {}),
  menu: method("menu", () => {}),
  capture: method("capture", async () => false),
  promptStash: method("promptStash", async () => []),
  stashPrompt: method("stashPrompt", async () => ({ ok: true as const, id: "stashed" })),
  unstashPrompt: method("unstashPrompt", async () => true),
  readEditable: method("readEditable", async () => ({ kind: "refused" as const, why: "missing" as const })),
  saveEditable: method("saveEditable", async () => ({ ok: true as const, version: "saved" })),
  unsavedEdits: method("unsavedEdits", () => {}),
  readShown: method("readShown", async (): Promise<ShownRead> => ({ kind: "missing" })),
  openShown: method("openShown", async () => {}),
  saveShownCopy: method("saveShownCopy", async () => false),
  sendToHost: method("sendToHost", async () => ({ ok: false as const, reason: "a story has no other computer" })),
  copyFromHost: method("copyFromHost", async () => null),
  forwardHostPort: method("forwardHostPort", async () => ({ ok: false as const, reason: "storybook" })),
  scratchPage: method("scratchPage", async () => null),
  popOut: method("popOut", async () => {}),
  dragOut: method("dragOut", async () => false),
  putBack: method("putBack", async () => {}),
  popped: method("popped", async () => []),
  pinWindow: method("pinWindow", async () => false),
  setMinWidth: method("setMinWidth", () => {}),
  postNotice: method("postNotice", async () => false),
  starRepo: method("starRepo", async () => false),
  ghStarStatus: method("ghStarStatus", async () => "none" as const),
  clearNotices: method("clearNotices", () => {}),
  setBadge: method("setBadge", () => {}),
  requestAttention: method("requestAttention", () => {}),
  appFocused: method("appFocused", async () => true),
  appendDiagnostic: method("appendDiagnostic", () => {}),
  relayDiagnostic: method("relayDiagnostic", () => {}),
  relayThreads: method("relayThreads", () => {}),
  showDiagnostics: method("showDiagnostics", () => {}),
  toWorkspace: method("toWorkspace", () => {}),
  revealDiagnosticsLog: method("revealDiagnosticsLog", async () => false),
  windowDrags: method("windowDrags", async () => 0),
  windowControls: method("windowControls", () => {}),
  nativeAppearance: method("nativeAppearance", () => {}),
  interfaceScale: method("interfaceScale", async () => null),
  windowButton: method("windowButton", () => {}),
  popupMenu: method("popupMenu", () => {}),
  showContextMenu: method("showContextMenu", async () => null),
  pendingUpdate: method("pendingUpdate", async () => null),
  installUpdate: method("installUpdate", () => {}),
  updateEngine: method("updateEngine", async () => {}),
  voiceProbe: method("voiceProbe", async () => ({
    kokoro: { sidecar: false, model: false, onDisk: [], ready: false, failed: false },
    piper: { sidecar: false, onDisk: [], ready: false, failed: false },
    whisper: { runtime: false, model: false, packaged: true },
    apple: { helper: false, available: false },
    logPath: "/Users/sample/.commandslate/voice/tts.log",
  })),
  voiceSynth: method("voiceSynth", async () => ({ state: "failed" })),
  voiceInterrupt: method("voiceInterrupt", () => {}),
  voiceDownload: method("voiceDownload", () => pending()),
  voiceCancelDownload: method("voiceCancelDownload", () => {}),
  whisperWarm: method("whisperWarm", async () => false),
  whisperTranscribe: method("whisperTranscribe", () => pending()),
  appleSpeechTranscribe: method("appleSpeechTranscribe", () => pending()),
  ttsLog: method("ttsLog", () => {}),
  micAccess: method("micAccess", async () => false),
  voiceCallJoin: method("voiceCallJoin", async () => ({ state: "notSetUp" })),
  voiceCallLeave: method("voiceCallLeave", () => undefined),
  voiceCallStatus: method("voiceCallStatus", async () => VOICE_CALL_UNAVAILABLE),
  voiceCallConfigure: method("voiceCallConfigure", async () => VOICE_CALL_UNAVAILABLE),
  voiceCallKey: method("voiceCallKey", async () => VOICE_CALL_UNAVAILABLE),
  voiceCallSignIn: method("voiceCallSignIn", async () => VOICE_CALL_UNAVAILABLE),
  voiceCallRetry: method("voiceCallRetry", async () => VOICE_CALL_UNAVAILABLE),
  voiceCallRemove: method("voiceCallRemove", async () => VOICE_CALL_UNAVAILABLE),
  openSoundSettings: method("openSoundSettings", async () => true),
  browserControl: method("browserControl", async (job) => ({ requestId: job.request.requestId, status: "unavailable" as const, message: "Storybook has no browser to drive." })),
  browserAgentStop: method("browserAgentStop", () => {}),
  browserViewportFit: method("browserViewportFit", () => {}),
  browserCopyScreenshot: method("browserCopyScreenshot", async () => true),
  browserPick: method("browserPick", async () => null),
  browserPickEnd: method("browserPickEnd", () => {}),
  browserClearData: method("browserClearData", async () => {}),

  browserImportCookies: async () => null,
  browserActivity: method("browserActivity", async () => IDLE_ACTIVITY),
  plugins: method("plugins", async () => []),
  installPlugin: method("installPlugin", async () => ({ ok: false as const, reason: "Storybook installs nothing" })),
  installPluginFromGit: method("installPluginFromGit", async () => ({ ok: false as const, reason: "Storybook installs nothing" })),
  updatePluginFromGit: method("updatePluginFromGit", async () => ({ ok: true as const, updated: false })),
  publishPluginToGit: method("publishPluginToGit", async () => ({ ok: false as const, reason: "Storybook publishes nothing" })),
  setPluginFollow: method("setPluginFollow", async () => {}),
  checkoutPluginRepo: method("checkoutPluginRepo", async () => ({ ok: false as const, reason: "Storybook clones nothing" })),
  removePlugin: method("removePlugin", async () => {}),
  setPluginEnabled: method("setPluginEnabled", async () => {}),
  removedBundledPlugins: method("removedBundledPlugins", async () => []),
  restoreBundledPlugins: method("restoreBundledPlugins", async () => []),
  stagePluginDocument: method("stagePluginDocument", async () => null),
  stageChartDocument: method("stageChartDocument", async () => null),
  stageCanvasDocument: method("stageCanvasDocument", async () => null),
  pluginHost: method("pluginHost", async () => ({ ok: false as const, reason: "Storybook has no host" })),
  answerPluginTool: method("answerPluginTool", async () => {}),
  readPickedImage: method("readPickedImage", async () => null),
  workspaceRepos: method("workspaceRepos", async () => []),
  environments: method("environments", async () => []),
  pairEnvironment: method("pairEnvironment", async () => ({ ok: false as const, reason: "Storybook does not pair" })),
  renameEnvironment: method("renameEnvironment", async () => false),
  removeEnvironment: method("removeEnvironment", async () => false),
  reconnectEnvironment: method("reconnectEnvironment", async () => false),
  nearbyEnvironments: method("nearbyEnvironments", async () => []),
  beginNearbyPairing: method("beginNearbyPairing", async () => ({ ok: false as const, reason: "no network in a story" })),
  confirmNearbyPairing: method("confirmNearbyPairing", async () => ({ ok: false as const, reason: "no network in a story" })),
  cancelNearbyPairing: method("cancelNearbyPairing", async () => undefined),
  sshHosts: method("sshHosts", async () => []),
  addSshTarget: method("addSshTarget", async () => ({ ok: false as const, reason: "no network in a story" })),
  loginItem: method("loginItem", async () => ({ supported: false, on: false })),
  phone: method("phone", async () => ({ on: false, state: "off" as const, lan: { on: false, state: "off" as const }, phones: [] })),
  setLoginItem: method("setLoginItem", async () => ({ supported: false, on: false })),
  backgroundService: method("backgroundService", async () => ({ supported: false, on: false })),
  setBackgroundService: method("setBackgroundService", async () => ({ supported: false, on: false })),
  spaceEnvironmentDefaults: method("spaceEnvironmentDefaults", async () => ({})),
  setSpaceEnvironmentDefault: method("setSpaceEnvironmentDefault", async () => {}),
  onEvent: (listener) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
};

/** Puts [mock] behind the bridge; the preview calls it before each story. */
export function setBridgeMock(mock: BridgeMock | undefined): void {
  current = mock ?? {};
}

/** Sends [event] to every `onEvent` listener, as the main process would. */
export function emitBridgeEvent(event: BridgeEvent): void {
  log("event", event);
  for (const listener of listeners) listener(event);
}
