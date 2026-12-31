// What a browser tab may ask of the main process. A tab is another view of
// the app, sharing its one engine connection, so anything that belongs to a
// window of the app's own is not a tab's: it never hosts the outside agents'
// endpoint, answers an agent's browser tools or sign-in prompts, draws the
// menu bar, pops a thread out, takes the update, or uses voice.
//
// An allow-list: a channel not named here is refused, so a bridge entry added
// later is an app window's only until someone decides a tab may have it.
// Refused on purpose: `browserControl`, `showContextMenu` (a native menu
// needs a window to pop over; a tab draws the page's own menus instead) and
// `forwardHostPort` (a port opened on this computer's loopback is no use to a
// tab on another device).
import type { Answer, BridgeEvent, VoiceProbe } from "../../shared/bridge.ts";
import { CHANNEL } from "../../shared/bridge.ts";
import { IDLE_ACTIVITY } from "../../shared/browserControl.ts";
import { VOICE_CALL_UNAVAILABLE } from "../../shared/voiceCall.ts";

type Channel = (typeof CHANNEL)[keyof typeof CHANNEL];

/** Channels a tab calls as an app window does. */
const ALLOWED: ReadonlySet<Channel> = new Set<Channel>([
  CHANNEL.status,
  CHANNEL.machine,
  CHANNEL.pickFolders,
  CHANNEL.pickFiles,
  CHANNEL.savePasted,
  CHANNEL.saveDropped,
  CHANNEL.dropPluginFile,
  CHANNEL.openFolder,
  CHANNEL.openInApps,
  CHANNEL.openIn,
  CHANNEL.openInBrowser,
  CHANNEL.ask,
  CHANNEL.input,
  CHANNEL.promptStash,
  CHANNEL.stashPrompt,
  CHANNEL.unstashPrompt,
  CHANNEL.readEditable,
  CHANNEL.saveEditable,
  CHANNEL.readShown,
  CHANNEL.openShown,
  CHANNEL.saveShownCopy,
  CHANNEL.sendToHost,
  CHANNEL.copyFromHost,
  CHANNEL.scratchPage,
  CHANNEL.popped,
  CHANNEL.appendDiagnostic,
  CHANNEL.revealDiagnosticsLog,
  CHANNEL.windowDrags,
  CHANNEL.plugins,
  CHANNEL.installPlugin,
  CHANNEL.installPluginFromGit,
  CHANNEL.updatePluginFromGit,
  CHANNEL.publishPluginToGit,
  CHANNEL.setPluginFollow,
  CHANNEL.checkoutPluginRepo,
  CHANNEL.removePlugin,
  CHANNEL.setPluginEnabled,
  CHANNEL.removedBundledPlugins,
  CHANNEL.restoreBundledPlugins,
  CHANNEL.stagePluginDocument,
  CHANNEL.stageChartDocument,
  CHANNEL.stageCanvasDocument,
  CHANNEL.pluginHost,
  CHANNEL.readPickedImage,
  CHANNEL.workspaceRepos,
  CHANNEL.environments,
  CHANNEL.pairEnvironment,
  CHANNEL.renameEnvironment,
  CHANNEL.removeEnvironment,
  CHANNEL.reconnectEnvironment,
  CHANNEL.nearbyEnvironments,
  CHANNEL.beginNearbyPairing,
  CHANNEL.confirmNearbyPairing,
  CHANNEL.cancelNearbyPairing,
  CHANNEL.sshHosts,
  CHANNEL.addSshTarget,
  CHANNEL.loginItem,
  CHANNEL.setLoginItem,
  CHANNEL.spaceEnvironmentDefaults,
  CHANNEL.setSpaceEnvironmentDefault,
]);

const NO_VOICE: VoiceProbe = {
  kokoro: { sidecar: false, model: false, onDisk: [], ready: false, failed: false },
  piper: { sidecar: false, onDisk: [], ready: false, failed: false },
  whisper: { runtime: false, model: false, packaged: false },
  apple: { helper: false, available: false, reason: "not in a browser tab" },
  logPath: "",
};

/**
 * What a tab is answered, without the handler running, on a channel that is
 * an app window's: the quiet "no" the UI already handles (false, null, a
 * no-op), so a control that slipped through does nothing rather than fail.
 */
const ANSWERED: ReadonlyMap<Channel, unknown> = new Map<Channel, unknown>([
  [CHANNEL.askPermission, "declined"],
  // What starts with this computer is changed from the app on it.
  [CHANNEL.backgroundService, { supported: false, on: false }],
  [CHANNEL.setBackgroundService, { supported: false, on: false }],
  [CHANNEL.openPermissionSettings, undefined],
  // A tab cannot tell, and the app window it mirrors shows the answer.
  [CHANNEL.localNetworkAccess, "unknown"],
  [CHANNEL.menu, undefined],
  [CHANNEL.capture, false],
  // A tab's own page asks before it closes over unsaved edits.
  [CHANNEL.unsavedEdits, undefined],
  [CHANNEL.popOut, undefined],
  [CHANNEL.dragOut, false],
  [CHANNEL.putBack, undefined],
  [CHANNEL.pinWindow, false],
  [CHANNEL.setMinWidth, undefined],
  [CHANNEL.postNotice, false],
  // A tab never runs the host's `gh`; the page opens the repo in the tab's browser.
  [CHANNEL.starRepo, false],
  [CHANNEL.ghStarStatus, "none"],
  [CHANNEL.clearNotices, undefined],
  [CHANNEL.setBadge, undefined],
  [CHANNEL.requestAttention, undefined],
  [CHANNEL.appFocused, false],
  [CHANNEL.relayDiagnostic, undefined],
  [CHANNEL.relayThreads, undefined],
  [CHANNEL.showDiagnostics, undefined],
  [CHANNEL.toWorkspace, undefined],
  [CHANNEL.windowControls, undefined],
  [CHANNEL.nativeAppearance, undefined],
  // A tab is scaled by its browser's own zoom, and has no window buttons.
  [CHANNEL.interfaceScale, null],
  [CHANNEL.windowButton, undefined],
  [CHANNEL.popupMenu, undefined],
  [CHANNEL.pendingUpdate, null],
  [CHANNEL.installUpdate, undefined],
  [CHANNEL.updateEngine, undefined],
  [CHANNEL.voiceProbe, NO_VOICE],
  [CHANNEL.voiceSynth, { state: "failed" }],
  [CHANNEL.voiceInterrupt, undefined],
  [CHANNEL.voiceDownload, "Voice is not available in a browser tab."],
  [CHANNEL.voiceCancelDownload, undefined],
  [CHANNEL.whisperWarm, false],
  [CHANNEL.whisperTranscribe, { error: "Dictation is not available in a browser tab." }],
  [CHANNEL.appleSpeechTranscribe, { error: "Dictation is not available in a browser tab." }],
  [CHANNEL.ttsLog, undefined],
  [CHANNEL.micAccess, false],
  [CHANNEL.voiceCallJoin, { state: "notSetUp" }],
  [CHANNEL.voiceCallLeave, undefined],
  [CHANNEL.voiceCallStatus, VOICE_CALL_UNAVAILABLE],
  [CHANNEL.voiceCallConfigure, VOICE_CALL_UNAVAILABLE],
  [CHANNEL.voiceCallKey, VOICE_CALL_UNAVAILABLE],
  [CHANNEL.voiceCallSignIn, VOICE_CALL_UNAVAILABLE],
  [CHANNEL.voiceCallRetry, VOICE_CALL_UNAVAILABLE],
  [CHANNEL.voiceCallRemove, VOICE_CALL_UNAVAILABLE],
  [CHANNEL.openSoundSettings, false],
  [CHANNEL.browserActivity, IDLE_ACTIVITY],
  [CHANNEL.browserAgentStop, undefined],
  [CHANNEL.browserViewportFit, undefined],
  [CHANNEL.browserCopyScreenshot, false],
  [CHANNEL.browserPick, null],
  [CHANNEL.browserPickEnd, undefined],
  [CHANNEL.browserClearData, undefined],
  [CHANNEL.browserImportCookies, null],
  [CHANNEL.answerPluginTool, undefined],
  // Pairing a phone hands out a key to this computer, so it is an app window's alone.
  [CHANNEL.phone, null],
]);

/**
 * Engine requests that are the app window's role on the one connection every
 * window and tab shares: hosting the outside agents' endpoint (naming the
 * workspaces it reaches), and answering a browser request or a sign-in or
 * confirm prompt the engine put to the window.
 */
export const WINDOW_ONLY_ASKS: ReadonlySet<string> = new Set(["hostOutsideAgents", "browserControlResult", "answerOutsideApproval", "answerOperatorConfirm"]);

export type TabRule =
  /** The handler runs, for the tab. */
  | { kind: "run" }
  /** The tab gets [value] and nothing runs. */
  | { kind: "answer"; value: unknown }
  /** The call fails with [reason]. */
  | { kind: "refuse"; reason: string };

/** What happens when a tab calls [channel] with [args]. */
export function tabRule(channel: string, args: readonly unknown[]): TabRule {
  if (channel === CHANNEL.ask) {
    const body = args[0];
    const type = body && typeof body === "object" ? (body as { type?: unknown }).type : undefined;
    if (typeof type !== "string") return { kind: "refuse", reason: "an engine request names its type" };
    if (WINDOW_ONLY_ASKS.has(type)) {
      const answer: Answer = { ok: false, reason: `${type} is the app window's to send, not a browser tab's`, code: "notInTab" };
      return { kind: "answer", value: answer };
    }
    return { kind: "run" };
  }
  if (ALLOWED.has(channel as Channel)) return { kind: "run" };
  if (ANSWERED.has(channel as Channel)) return { kind: "answer", value: ANSWERED.get(channel as Channel) };
  return { kind: "refuse", reason: `${channel} is not available in a browser tab` };
}

/**
 * Whether [event], which `send()` gives every app window, goes to tabs too.
 * Everything does except what only a window of the app's own acts on: an
 * agent's browser driving and the menu bar's commands, which the main
 * process sends to one window and never through `send()` anyway, and phone
 * access, whose status holds the pairing link.
 */
export function tabsHear(event: BridgeEvent): boolean {
  return event.type !== "browserActivity" && event.type !== "menu" && event.type !== "pluginToolCall" && event.type !== "phone";
}
