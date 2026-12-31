// What the renderer can ask of the main process. The renderer opens no socket
// to the engine: that connection lives in main, and this is its whole door.
// (A voice call's LiveKit room is the one socket a window opens itself.)
import type { Reply, Request, ThreadListRow, ThreadRecord } from "../engine/wire.ts";
import type { BrowserActivity, BrowserControlJob, BrowserControlResult, BrowserPick } from "./browserControl.ts";
import type { InstalledPlugin, PluginHostCall, PluginToolCall, PluginToolResult, WorkspaceRepo } from "./plugins.ts";
import type { PhoneAction, PhoneStatus } from "./phone.ts";
import type { VoiceCallKeyService, VoiceCallSettings, VoiceCallStatus } from "./voiceCall.ts";

/** A point on the screen, in the OS's points. */
export type ScreenPoint = { x: number; y: number };
/** What a page saw of a drag out of its window: how long, in ms, it was last outside before it ended (0: never). */
export type DragOutSeen = { outsideFor: number };

/** A popped window is keyed by its thread's id, or by this and its teammate's. */
const TEAMMATE_KEY = "teammate:";
export const teammateKey = (teammateId: string): string => `${TEAMMATE_KEY}${teammateId}`;
/** The teammate a popped window's key names; null for a thread's. */
export const teammateOfKey = (key: string): string | null => (key.startsWith(TEAMMATE_KEY) ? key.slice(TEAMMATE_KEY.length) : null);

/** A request without its id, per member so the union keeps its fields. */
export type RequestBody<T extends Request = Request> = T extends Request ? Omit<T, "id"> : never;

export type EngineStatus = {
  state: "starting" | "ready" | "lost";
  dataDir: string;
  /** Why it is not ready, as the engine or the socket said it. */
  why?: string;
  engineVersion?: string;
  capabilities?: string[];
  /** An update of the engine to this app's build, under way; absent when it is on this build. */
  update?: EngineUpdate;
  /** This app runs from source, where nothing replaces an older engine: it is rebuilt by hand. */
  fromSource?: boolean;
};

/** The engine update under way (`main/engineUpgrade.ts`), as the bottom bar and the tray show it. */
export type EngineUpdate = {
  /** The engine's version now. */
  readonly from: string;
  /** This app's, which it goes to. */
  readonly to: string;
  /** In place (upg1), every agent and terminal kept; else a restart once nothing runs. */
  readonly inPlace: boolean;
  /** What an in-place update waits on, in the engine's words; null when nothing, or not said. */
  readonly waitingOn: string | null;
};

/** The app update being fetched (`main/updates.ts`), as the update arrow draws it. */
export type UpdateDownload = {
  readonly version: string;
  /** "installing" once downloaded, until the app restarts into it. */
  readonly phase: "downloading" | "installing";
  /** 0 to 1; null before the first progress report. */
  readonly fraction: number | null;
};

export type Answer =
  | { ok: true; reply: Reply }
  /** [refusal] is the engine's error reply whole, when it gave one. */
  | { ok: false; reason: string; code?: string; refusal?: Record<string, unknown> };

export type EnvironmentRoute = { readonly kind: "lan"; readonly host: string; readonly port: number } | { readonly kind: string; readonly [key: string]: unknown };

export type EnvironmentState = "connecting" | "ready" | "offline" | "auth_failed" | "cert_mismatch" | "version_mismatch";

/**
 * A computer sharing on the local network, as it answered discovery (env1).
 * What it says of itself is for show; pairing is what proves it.
 */
export type NearbyEnvironment = {
  readonly hostName: string;
  readonly host: string;
  readonly port: number;
  readonly fingerprint: string;
  /** Whether its operator has a pairing window open now. */
  readonly pairing: boolean;
  /** Its certificate is one this computer already pinned. */
  readonly alreadyPaired: boolean;
};

/** A target to add over SSH: what `ssh` is given, and whether to keep its engine running there. */
export type SshTargetRequest = {
  /** `user@host`, `host` or a `Host` alias from ~/.ssh/config. */
  readonly destination: string;
  readonly sshPort?: number;
  /** Installs the engine as a service on the target when it is not running there. */
  readonly keepRunning: boolean;
};

/** Where adding a target over SSH has got to: signing in, starting CommandSlate there, turning sharing on, pairing. */
export type SshTargetStep = "connecting" | "starting" | "sharing" | "pairing";

/** A nearby pairing under way: the digits to compare with the other computer's (env1). */
export type NearbyPairingStarted = { ok: true; pairingId: string; digits: string; hostName: string; expiresAt: number } | { ok: false; reason: string };

/** A paired remote environment's identity and live connection status (env1). */
export type EnvironmentStatus = {
  readonly id: string;
  readonly name: string;
  readonly deviceId: string;
  readonly pinnedCert: string;
  readonly routes: readonly EnvironmentRoute[];
  readonly state: EnvironmentState;
  readonly why?: string;
  readonly engineVersion?: string;
  readonly capabilities?: string[];
  readonly lastConnectedAt?: number;
  /** How the device token is kept: "file" when there was no keychain to seal it, "unreadable" when the keychain will not open it now. */
  readonly tokenKeeping?: TokenKeeping;
};

/** Where a target's device token is kept: sealed by the keychain, readable in a file only this account can open, or sealed but not openable now. */
/** `gh` signed out or missing ("none"), else whether its account has starred the app's repo. */
export type GhStar = "none" | "unstarred" | "starred";

export type TokenKeeping ="keychain" | "file" | "unreadable";

export type BridgeEvent =
  | { type: "status"; status: EngineStatus }
  | { type: "environments"; environments: EnvironmentStatus[] }
  | { type: "output"; sessionId: string; bytes: Uint8Array; environmentId?: string }
  | { type: "lines"; sessionId: string; count: number; environmentId?: string }
  | { type: "notice"; reply: Reply; environmentId?: string }
  | { type: "menu"; command: WorkspaceCommand }
  /** The keys of the threads and teammates in windows of their own, whenever one pops out or goes back. */
  /** The prompt stash changed, here or in another window. */
  | { type: "promptStash" }
  /** A project came to start its threads on another computer, picked on a phone. */
  | { type: "spaceEnvironmentDefaults"; defaults: Record<string, string> }
  | { type: "popped"; threads: string[] }
  /** A system notification was clicked; `target` is what it was posted for. */
  | { type: "noticeClicked"; target: string }
  /** The app came to the front, or went behind another one. */
  | { type: "appFocus"; focused: boolean }
  /** This window's focus or full screen moved, on macOS once it has asked for a scale. */
  | { type: "windowFrame"; frame: WindowFrame }
  /** The OS opened a `commandslate://pair?code=...` link: its code, for Settings > Environments to show and the operator to pair or not. */
  | { type: "pairLink"; code: string }
  /** Adding a target over SSH moved on to [step]. */
  | { type: "sshTargetStep"; step: SshTargetStep }
  /** Phone access moved: a phone asks to pair, connected, or was removed. App windows only. */
  | { type: "phone"; status: PhoneStatus }
  /** A voice download's progress; [total] is null when the size is unknown. */
  | { type: "voiceDownload"; key: string; received: number; total: number | null }
  /** How many warm whisper servers are loading their model, across the app. */
  | { type: "whisperLoading"; count: number }
  /** The voice call's setup moved: installing, ready, running, failed, off. */
  | { type: "voiceCall"; status: VoiceCallStatus }
  /** CommandVoice asked for speech to stop (`voice/stop-speaking.flag`). */
  | { type: "stopSpeaking" }
  /** The update the title bar's arrow offers, or null once there is none. */
  | { type: "update"; version: string | null }
  /** The app update's download and install, or null once none is under way. */
  | { type: "updateDownload"; download: UpdateDownload | null }
  /** A popped thread window's Diagnostics entry, for the workspace window's page, badge and log. */
  | { type: "diagnostic"; entry: RelayedDiagnostic }
  /** A popped thread window's Details: Settings > Diagnostics in the workspace window. */
  | { type: "showDiagnostics" }
  /** The workspace window's thread list, handed to the popped windows so they need not read it themselves. */
  | { type: "threads"; list: RelayedThreads }
  /** What an agent driving this window's Browser is doing, for the overlay over the page. */
  | { type: "browserActivity"; activity: BrowserActivity }
  /** A plugin was installed, removed, or turned on or off. */
  | { type: "pluginsChanged" }
  /** An agent called a plugin's tool; the workspace window answers with `answerPluginTool`. */
  | { type: "pluginToolCall"; call: PluginToolCall };

/** A host call's outcome: the value, or the reason the plugin's logic sees. */
export type PluginHostAnswer = { ok: true; value: unknown } | { ok: false; reason: string };

/** The workspace window's threads and list rows for [workspaceDir], as it last read them. */
export type RelayedThreads = { workspaceDir: string; threads: ThreadRecord[]; rows: ThreadListRow[] };

/** One Diagnostics entry as a popped window recorded it, already redacted. */
export type RelayedDiagnostic = {
  area: string;
  message: string;
  error?: string;
  stack?: string;
  context: Record<string, string>;
  suppressed: number;
};

/**
 * Where a voice call connects; or `notSetUp` while the call is off in
 * Settings > Voice, `installing` while it is being fetched, `failed` with
 * the reason when it could not be installed or started.
 */
export type VoiceCallJoin = { state: "ready"; url: string; token: string } | { state: "notSetUp" } | { state: "installing" } | { state: "failed"; message: string };

/** What read-aloud and dictation can use on this machine, as the main process found it. */
export type VoiceProbe = {
  kokoro: {
    /** The `kokoro-synth` sidecar was found. */
    sidecar: boolean;
    model: boolean;
    /** Catalog voice ids whose `.bin` is on disk. */
    onDisk: string[];
    /** On disk and runnable: the sidecar, the model and not written off this run. */
    ready: boolean;
    /** Written off after repeated failures this run. */
    failed: boolean;
  };
  /** Piper voices, run by the same sidecar; each voice is its own model. */
  piper: {
    sidecar: boolean;
    /** Catalog voice ids whose `.onnx` and `.onnx.json` are on disk. */
    onDisk: string[];
    ready: boolean;
    failed: boolean;
  };
  whisper: {
    /** whisper-cli was found. */
    runtime: boolean;
    model: boolean;
    /** A packaged app, whose runtime a reinstall restores; else a checkout, where tool/fetch_whisper stages it. */
    packaged: boolean;
  };
  /** Apple Speech (SpeechAnalyzer, macOS 26+), through the `apple-speech` helper. */
  apple: {
    /** The helper was found; never on Linux or Windows. */
    helper: boolean;
    /** This Mac can transcribe with it: macOS 26+ and a supported language. */
    available: boolean;
    /** Why not, when the helper said. */
    reason?: string;
  };
  /** The read-aloud diagnostics log. */
  logPath: string;
};

/** The neural engine read-aloud speaks with; the OS voice sits beneath either. */
export type ReadAloudEngine = "kokoro" | "piper";

/** One utterance: its PCM (s16le mono at [sampleRate]), interrupted, or not spoken. */
export type VoiceSynth = { state: "spoken"; pcm: Uint8Array; sampleRate: number } | { state: "interrupted" } | { state: "failed" };

/** What turns speech into text: nothing (no mic buttons), Apple Speech (macOS), or whisper.cpp. */
export type DictationEngine = "off" | "apple" | "whisper";

/** As `settings.json`'s `dictation` holds it. The decode tuning is whisper.cpp's only. */
export type DictationOptions = {
  /** Unset: Apple Speech where this Mac has it, else whisper.cpp. */
  engine?: DictationEngine;
  /** Words taken out of every transcript (fillers such as "um"), matched whole and case-blind. */
  skipWords: string[];
  threads: number;
  beamSize: number;
  temperatureFallback: boolean;
  suppressNonSpeech: boolean;
  noSpeechThreshold: number;
  initialPrompt: string;
  inputDeviceId?: string;
  inputDeviceLabel?: string;
};

/** What a voice download fetches. */
export type VoiceDownload = { kind: ReadAloudEngine; voiceId: string } | { kind: "whisper" };

/** A system notification the workspace window posts. One posted under an id already showing replaces it. */
export type SystemNotice = {
  id: string;
  title: string;
  body: string;
  /** What a click opens, handed back as `noticeClicked`. */
  target?: string;
  /** Stacks it with the others of its thread in the OS list (macOS and Windows). */
  group?: string;
  sound: boolean;
  /** How long it stays in the OS list; 0 leaves it there. */
  clearAfterMs: number;
};

/** How small and how large the interface may be drawn; 1 is its own size. */
export const INTERFACE_SCALE = { min: 0.8, max: 1.5 };

/** What the page needs to know of its window's frame to draw the macOS traffic lights itself. */
export type WindowFrame = {
  /** The native lights are hidden and the page draws its own: on macOS, scaled, out of full screen. */
  drawsLights: boolean;
  focused: boolean;
};

/** What a traffic light does; "zoom" is the green one's with Option held. */
export type WindowButton = "close" | "minimize" | "fullScreen" | "zoom";

/** What the menu bar is drawn from; the window says it again whenever it moves. */
export type MenuState = {
  /** The View items' accelerators, from Settings > Keyboard; none for a chord a menu cannot carry. */
  keys: Partial<Record<"palette" | "projects" | "search" | DeckToggle | "capture", string>>;
  /** Whether a workspace is open, so the View and Terminal items have something to act on. */
  board: boolean;
  workspaces: { dir: string; name: string; active: boolean }[];
  /** The open workspace's folders in its order, each named as the Repositories menu lists it. */
  repos: { folder: string; name: string }[];
};

/** The Projects hub's deck tabs the Repositories menu opens a repo on. */
export type RepoSurface = "git" | "checks" | "prs" | "files";

/** The View items that show or hide a deck tab. */
export type DeckToggle = "sourceControl" | "explorer" | "turnDiffs" | "browser" | "deckTerminal";

/** A menu item the window carries out. */
export type MenuCommand =
  | { kind: "settings" | "newWorkspace" | "projects" | "search" | "palette" | DeckToggle | "worktrees" | "newTerminal" | "toggleTerminal" | "capture" | "scaleUp" | "scaleDown" | "scaleReset" }
  | { kind: "workspace"; dir: string }
  /** Repositories > repo > surface: the Projects hub, on that repo, its deck on that tab. */
  | { kind: "repoSurface"; folder: string; surface: RepoSurface };

/** What the workspace window runs: a menu item, or a palette pick made in a popped thread's window. */
/** A message of a chat, and what to find in it. */
export type FindAt = { messageId: string; query: string };

export type WorkspaceCommand =
  | MenuCommand
  /** [workspaceDir]: a thread or bot of another space, which opens first. [find]: the message to land on, and the words lit in it. */
  | { kind: "thread"; id: string; workspaceDir?: string; find?: FindAt }
  | { kind: "teammate"; id: string; workspaceDir?: string }
  | { kind: "view"; view: "team" | "insights" }
  | { kind: "importConversations" }
  | { kind: "newThread"; repos?: string[] };

/** What a new terminal starts with on this machine. */
export type Machine = {
  platform: NodeJS.Platform;
  home: string;
  shell: string;
  /** This app's main process, the root of what the resource viewer calls the app. */
  pid: number;
  /** The app's own version, as the About page reports it. */
  version: string;
};

/** A first-run step this process asks the OS about; the engine keeps the answers. */
export type SystemPermission = "notifications" | "localNetwork";
export type PermissionAnswer = "allowed" | "declined";
/** Whether the OS lets this app reach the local network: macOS gates it per app; elsewhere it is never needed. */
export type LocalNetworkAccess = "allowed" | "blocked" | "notNeeded" | "unknown";

export type FolderPick = {
  /** The dialog's title bar or message line. */
  message: string;
  /** The confirm button's word. */
  prompt: string;
  startIn?: string;
  many?: boolean;
};

/** What a cookie file brought: the cookies now in the Browser, and the rows that were not taken. */
export type BrowserCookieImport = { imported: number; skipped: number };

export type FilePick = {
  message: string;
  prompt: string;
};

/**
 * Where a file sent to a paired computer goes (files1): with threadId, repo
 * and path, that file of the thread's checkout there; otherwise its space's
 * `dropped/`, as a chat's attachment. workspaceDir is the space's folder
 * there.
 */
export type HostFileTarget = {
  workspaceDir: string;
  threadId?: string;
  repo?: string;
  path?: string;
  /** Write over a file already at path. */
  replace?: boolean;
};

/** A file of a thread's checkout on a paired computer (files1), named as threadWork names it. */
export type HostFileSource = {
  workspaceDir: string;
  threadId?: string;
  folder?: string;
  teammateId?: string;
  repo: string;
  path: string;
};

/** A file of a checkout to edit: on this computer, or with [environmentId] on that paired one. */
export type EditSource = HostFileSource & { environmentId?: string };
/** How a file's text is written, which a save keeps. */
export type TextFormat = { encoding: "utf8" | "utf16le" | "utf16be"; bom: boolean; eol: "\n" | "\r\n" | "\r" };
/** Why a file is not edited: it holds no text, is over the size limit, is in no encoding this keeps, is gone, is not in the checkout, is on a computer too old to save safely, or could not be read or written. */
export type EditRefusal = "binary" | "tooLarge" | "encoding" | "missing" | "outside" | "hostTooOld" | "failed";
/**
 * A file read to be edited. Its text has `\n` line ends whatever the file's
 * are, and [version] names the bytes it was read from; `same` answers a read
 * of the version the caller already has.
 */
export type EditableRead = { kind: "text"; text: string; version: string; format: TextFormat } | { kind: "same" } | { kind: "refused"; why: EditRefusal; os?: string };
/** A save, or why not: `changed` when the file is not the version the edit began from, with what is there now. */
export type EditableSaved = { ok: true; version: string } | { ok: false; why: "changed"; now: EditableRead } | { ok: false; why: EditRefusal; os?: string };

/** What a composer holds, as it is set aside: its words, its files by path, its quotes, the threads it refers to and its modes. */
export type PromptDraft = {
  text: string;
  files: string[];
  /** `Quote`s, as the composer's `_lib/quotes.ts` has them. */
  quotes: object[];
  refs: { threadId: string; title: string }[];
  /** The folders a new thread's box had tagged. */
  repos?: string[];
  research?: boolean;
  diagram?: boolean;
  /** The space it was written in: its thread references mean nothing in another. */
  workspaceDir?: string;
  /** The title of the chat it was written in. */
  from?: string;
};
export type StashedPrompt = PromptDraft & {
  id: string;
  at: number;
  /** Those of its files that are not on disk any more. */
  missing?: string[];
};
export type PromptKept = { ok: true; id: string } | { ok: false; why: "full" | "empty" | "failed"; os?: string };

/** An app on this machine that a checkout or a file opens in. */
export type OpenInApp = {
  id: string;
  /** The product's own name, which is not translated. */
  label: string;
  kind: "editor" | "files" | "terminal";
  /** The app's icon as a data URL, where the OS gives one. */
  icon?: string;
};

/**
 * A file shown in the chat as `readShown` classifies it: gone, empty, a file
 * nothing here previews, one drawn from its URL (a page, a PDF, a picture),
 * or text read up to the preview's cap. [url] is its `cs-file:` address.
 */
export type ShownRead =
  | { kind: "missing" }
  | { kind: "empty" }
  | { kind: "external"; extension: string }
  | { kind: "url"; url: string }
  | { kind: "text"; text: string; truncated: boolean };

/**
 * What the window the page runs in can do. An app window can do it all; a
 * browser tab on the gateway (`main/gateway/`, `renderer/webBridge.ts`) is
 * another view of the same app, without what belongs to a window of the
 * app's own, and the UI hides those controls rather than let them fail.
 */
export type BridgeCapabilities = {
  /** A browser tab on the gateway, not an app window. */
  readonly tab: boolean;
  /** The deck's Browser panel, and answering agents' browser tools from it. */
  readonly browserPanel: boolean;
  /** Dictation, read-aloud and the microphone. */
  readonly voice: boolean;
  /** Windows of the app's own: pop out, put back, pin, the menu bar, the title bar's controls, Capture screenshot. */
  readonly windows: boolean;
  /** The app's update arrow and the engine's update. */
  readonly updates: boolean;
  /** A dropped file or folder has a path on this machine; else its bytes are uploaded and a folder cannot be dropped. */
  readonly dropPaths: boolean;
  /** Right-click menus are the OS's own (`showContextMenu`), not the page's; see `nativeMenusOn`. */
  readonly nativeMenus: boolean;
  /** Phone access and pairing a phone (Settings > Environments). */
  readonly phones: boolean;
};

/** An app window's: everything but native menus, which the preload turns on per platform (`nativeMenusOn`). */
export const APP_WINDOW_CAPABILITIES: BridgeCapabilities = { tab: false, browserPanel: true, voice: true, windows: true, updates: true, dropPaths: true, nativeMenus: false, phones: true };

/** A browser tab's. */
export const BROWSER_TAB_CAPABILITIES: BridgeCapabilities = { tab: true, browserPanel: false, voice: false, windows: false, updates: false, dropPaths: false, nativeMenus: false, phones: false };

/**
 * Whether an app window's right-click menus are native: the one platform
 * check, macOS only for now (widen it here). `CS_DESKTOP_HTML_MENUS=1` keeps
 * the page's own menus, for the e2e harness, whose specs click them by
 * `data-action`.
 */
export function nativeMenusOn(platform: string, env: Readonly<Record<string, string | undefined>>): boolean {
  return platform === "darwin" && env.CS_DESKTOP_HTML_MENUS !== "1";
}

/** One row of a native right-click menu (`Bridge.showContextMenu`): plain data, so it crosses the bridge. */
export type NativeMenuItem =
  | {
      type: "item";
      /** What `showContextMenu` answers when this row is chosen. */
      id: string;
      label: string;
      /** A quiet second line under the label. */
      sublabel?: string;
      enabled: boolean;
      /** Set: a checkmark row, ticked or not. */
      checked?: boolean;
      /** One letter or digit that chooses the row while the menu is open, shown at its end. */
      accelerator?: string;
      /** Rows that open beside this one; its own `id` is then never chosen. */
      submenu?: NativeMenuItem[];
      /**
       * A small mark before the label: a black-on-transparent PNG
       * (`data:image/png;base64,`) [MENU_ICON_PIXELS] square, shown at 16pt @2x
       * as a template image the OS tints. Longer than [MENU_ICON_MAX_LENGTH], or
       * not a PNG data URL, and the row shows none.
       */
      icon?: string;
    }
  | { type: "separator" };

/** A native menu row's icon, in pixels a side: 16pt at @2x. */
export const MENU_ICON_PIXELS = 32;
/** The longest icon data URL a native menu row takes; a 32px glyph is well under 4KB. */
export const MENU_ICON_MAX_LENGTH = 16 * 1024;

export interface Bridge {
  /** What this window can do; see BridgeCapabilities. */
  readonly capabilities: BridgeCapabilities;
  /** A `cs-file:` address as this window loads it: itself in an app window, the gateway's http address in a tab. */
  localUrl(address: string): string;
  /** Opens this whole UI in the operator's default browser, through the gateway; false when it could not. */
  openInBrowser(): Promise<boolean>;
  /** Writes a dropped file's bytes, which have no path here, to a temporary file under its own name and says where. */
  saveDropped(name: string, bytes: Uint8Array): Promise<string>;
  status(): Promise<EngineStatus>;
  machine(): Promise<Machine>;
  /** The folders the operator chose; empty when they cancelled. */
  pickFolders(pick: FolderPick): Promise<string[]>;
  /** The files the operator chose to attach; empty when they cancelled. */
  pickFiles(pick: FilePick): Promise<string[]>;
  /** Where a dropped or pasted file is on disk; empty for one that is only bytes. */
  pathOf(file: File): string;
  /** Writes a pasted picture's bytes to a temporary file and says where. */
  savePasted(extension: string, bytes: Uint8Array): Promise<string>;
  /** Writes a file a plugin's FileDrop took into the workspace's `dropped/` as a new file and gives the name it took; null when it could not. */
  dropPluginFile(workspaceDir: string, name: string, bytes: Uint8Array): Promise<string | null>;
  /** Makes the OS ask, where it asks at all, and says how it went. */
  askPermission(step: SystemPermission): Promise<PermissionAnswer>;
  /** Opens the OS settings page where a declined permission is changed. */
  openPermissionSettings(step: SystemPermission): Promise<void>;
  /** Whether the OS lets this app reach the local network now. */
  localNetworkAccess(): Promise<LocalNetworkAccess>;
  /** Shows a folder in the OS file manager. */
  openFolder(path: string): Promise<void>;
  /** The editors, file manager and terminal found on this machine. */
  openInApps(): Promise<OpenInApp[]>;
  /** Opens paths in one of those apps, or in the OS's default app for a null id. False when it did not start. */
  openIn(app: string | null, paths: string[]): Promise<boolean>;
  ask(body: RequestBody, environmentId?: string): Promise<Answer>;
  input(sessionId: string, data: string, environmentId?: string): void;
  /** Paired remote environments and their live connection statuses (env1). */
  environments(): Promise<EnvironmentStatus[]>;
  /** Redeems a single-use pairing code and starts connecting to the remote host (env1). */
  pairEnvironment(code: string, name?: string): Promise<{ ok: true; environment: EnvironmentStatus } | { ok: false; reason: string; code?: string }>;
  /** The computers sharing on the local network now (env1). */
  nearbyEnvironments(): Promise<NearbyEnvironment[]>;
  /** Starts pairing with one of them with no code; nothing is trusted or stored until it is confirmed (env1). */
  beginNearbyPairing(host: string, port: number): Promise<NearbyPairingStarted>;
  /** The operator says the digits match: waits for the other computer's approval, then stores the pairing (env1). */
  confirmNearbyPairing(pairingId: string, name?: string): Promise<{ ok: true; environment: EnvironmentStatus } | { ok: false; reason: string; code?: string }>;
  cancelNearbyPairing(pairingId: string): Promise<void>;
  /** The hosts named in ~/.ssh/config, to offer as SSH targets. */
  sshHosts(): Promise<string[]>;
  /**
   * Sets a target up over SSH and pairs with it through that session; each
   * step comes as an `sshTargetStep` event. A target paired already gains
   * the SSH route instead.
   */
  addSshTarget(request: SshTargetRequest, name?: string): Promise<{ ok: true; environment: EnvironmentStatus } | { ok: false; reason: string; code?: string }>;
  renameEnvironment(id: string, name: string): Promise<boolean>;
  removeEnvironment(id: string): Promise<boolean>;
  reconnectEnvironment(id: string): Promise<boolean>;
  /** Remembered default Run-on environment id per space key (env1). */
  spaceEnvironmentDefaults(): Promise<Record<string, string>>;
  setSpaceEnvironmentDefault(spaceKey: string, environmentId: string): Promise<void>;
  /** Phone access: does [action] and answers with where it stands; null in a browser tab. */
  phone(action: PhoneAction): Promise<PhoneStatus | null>;
  /** Whether the app opens when the operator signs in to this computer, which keeps a shared computer reachable after a restart. */
  loginItem(): Promise<{ supported: boolean; on: boolean }>;
  setLoginItem(on: boolean): Promise<{ supported: boolean; on: boolean }>;
  /** Whether the engine starts when the operator signs in, so automations run before the app is opened. */
  backgroundService(): Promise<{ supported: boolean; on: boolean }>;
  /** Rejects with the system's own words when it refuses. */
  setBackgroundService(on: boolean): Promise<{ supported: boolean; on: boolean }>;
  /** Redraws the menu bar from what the window now shows. */
  menu(state: MenuState): void;
  /** Pictures the asking window into a PNG under the temp folder and copies it; false when it could not. */
  capture(): Promise<boolean>;
  /** The prompts set aside from composers, newest first, across windows and restarts. */
  promptStash(): Promise<StashedPrompt[]>;
  /** Sets a draft aside; a full stash refuses it. */
  stashPrompt(draft: PromptDraft): Promise<PromptKept>;
  /** Takes a prompt off the stash: back in a composer, or, with [deleteFiles], for good. */
  unstashPrompt(id: string, deleteFiles: boolean): Promise<boolean>;
  /** A text file of a checkout as it is on disk, to edit; [known] is the version the page already shows. */
  readEditable(source: EditSource, known?: string): Promise<EditableRead>;
  /**
   * Writes [text] over the file while it is still version [expect]; with null
   * it makes the file again, only where none is, in [format]. Never writes
   * over a version the page has not named.
   */
  saveEditable(source: EditSource, text: string, expect: string | null, format: TextFormat): Promise<EditableSaved>;
  /** The files this window holds unsaved edits of, by name, so closing it asks first. */
  unsavedEdits(names: string[]): void;
  /** A file an agent showed in its chat as the chat's card previews it; only a file in a chat's own `shown/` folder is read. */
  /** With [environmentId], the file is one a chat on that computer shows (env1): it is fetched from there, and read from this computer's copy. */
  readShown(path: string, environmentId?: string): Promise<ShownRead>;
  /** Opens a file shown in the chat in the operator's default app. */
  openShown(path: string, environmentId?: string): Promise<void>;
  /** Saves a copy of a file shown in the chat where the operator picks; false when they cancelled or it failed. */
  saveShownCopy(path: string, environmentId?: string): Promise<boolean>;
  /** Sends a file on this computer to a paired one (files1) and says where it is there; missing when there is no such file here. */
  sendToHost(environmentId: string, localPath: string, target: HostFileTarget): Promise<{ ok: true; path: string } | { ok: false; reason: string; missing?: boolean }>;
  /**
   * Copies a file of a thread's checkout on a paired computer here (files1):
   * "keep" into this app's own copies, to open or drag out; "save" where the
   * operator picks. The copy's path; null when cancelled or it failed.
   */
  copyFromHost(environmentId: string, source: HostFileSource, how: "keep" | "save"): Promise<string | null>;
  /**
   * Opens a paired computer's loopback [port] on this computer's (tun1), so a
   * dev server one of its threads runs shows in the Browser here: the port
   * here, its own number when that is free. Not from a browser tab.
   */
  forwardHostPort(environmentId: string, port: number): Promise<{ ok: true; port: number } | { ok: false; reason: string }>;
  /** The local address a teammate's page is served at, for its deck's Browser; null when [path] is not a file in its scratch folder. */
  scratchPage(workspaceDir: string, teammateId: string, path: string): Promise<string | null>;
  /**
   * Opens a thread, or a teammate by `teammateKey`, in a window of its own, or
   * brings its window forward. [at] is the screen point a drag was let go at,
   * which the new window opens under.
   */
  popOut(key: string, workspaceDir: string, at?: ScreenPoint): Promise<void>;
  /**
   * A row dragged out of this window was let go with nothing taking it: main
   * pops it out under the pointer when the pointer is really outside every
   * window of the app, and says whether it did. [seen] is what the page saw,
   * for where the pointer cannot be read (Wayland).
   */
  dragOut(key: string, workspaceDir: string, seen: DragOutSeen): Promise<boolean>;
  /** Closes a popped window, which puts its thread or teammate back in the main one. */
  putBack(key: string): Promise<void>;
  /** The keys of the threads and teammates in windows of their own. */
  popped(): Promise<string[]>;
  /** Keeps this popped window above other apps' windows, or stops; with no [on], says whether it does. */
  pinWindow(on?: boolean): Promise<boolean>;
  /** The least width, in the page's pixels, this window may be made: its docked panels and the chat's own room. */
  setMinWidth(width: number): void;
  /** Posts a system notification; false when the OS would not show it. */
  postNotice(notice: SystemNotice): Promise<boolean>;
  /** Stars the app's repository through the signed-in `gh`; false when that could not be done. */
  starRepo(): Promise<boolean>;
  /** Whether `gh` is installed and signed in, and whether that account has starred the repo; asked once a run. */
  ghStarStatus(): Promise<GhStar>;
  /** Withdraws the notifications posted under [ids], or every one of ours. */
  clearNotices(ids?: string[]): void;
  /** The Dock's (or the launcher's) count; 0 takes it away. */
  setBadge(count: number): void;
  /** Bounces the Dock icon once; macOS only, as Settings offers it only there. */
  requestAttention(): void;
  /** Whether one of the app's windows has the keyboard. */
  appFocused(): Promise<boolean>;
  /** Appends one already-redacted Diagnostics entry to the rotated diagnostics.log. */
  appendDiagnostic(text: string): void;
  /** A popped window's entry, handed to the workspace window, which keeps the one log. */
  relayDiagnostic(entry: RelayedDiagnostic): void;
  /** The workspace window's thread list, handed to every popped window (a `threads` event there). */
  relayThreads(list: RelayedThreads): void;
  /** Brings the workspace window up on Settings > Diagnostics. */
  showDiagnostics(): void;
  /** Brings the workspace window up and runs [command] there: a popped window's pick of something only it shows. */
  toWorkspace(command: WorkspaceCommand): void;
  /** Shows diagnostics.log in the file manager; false when there is none yet. */
  revealDiagnosticsLog(): Promise<boolean>;
  /** How many window drags this session has started, across the app's windows. */
  windowDrags(): Promise<number>;
  /** Inks the window's own minimize, maximize and close in [symbolColor]; Linux only, where they lie over the title bar. */
  windowControls(symbolColor: string): void;
  /**
   * Tells main whether the window's deck is [dark], so the OS's own menus,
   * dialogs and title bar draw to match the app's theme rather than the
   * system's (`nativeTheme.themeSource`). An app window's only; a tab is ignored.
   */
  nativeAppearance(dark: boolean): void;
  /** Draws this window at [scale] (within `INTERFACE_SCALE`), its frame included, and says what the page now draws of it; null in a tab. */
  interfaceScale(scale: number): Promise<WindowFrame | null>;
  /** Does what a traffic light the page drew was clicked for. */
  windowButton(button: WindowButton): void;
  /** Opens the menu bar's menus as one popup at [x], [y] in the page's pixels; Linux only, where the bar is hidden. */
  popupMenu(x: number, y: number): void;
  /**
   * Pops [items] up as a native menu at [x], [y] in the page's pixels and
   * answers the chosen row's id, or null when it was dismissed. An app
   * window's only (`capabilities.nativeMenus`); a tab is refused.
   */
  showContextMenu(items: NativeMenuItem[], x: number, y: number): Promise<string | null>;
  /** The update waiting for the title bar's arrow, for a window opened after it was found. */
  pendingUpdate(): Promise<string | null>;
  /** The arrow's press: the update's details, then a restart into it when the operator agrees. */
  installUpdate(): void;
  /**
   * The bottom bar's engine update: one waiting on agents' turns finishes
   * now, their turns stopped once the operator agrees; one that cannot
   * update in place restarts, asked first while anything runs.
   */
  updateEngine(): Promise<void>;
  /** What read-aloud and dictation can use; re-read after a download. */
  voiceProbe(): Promise<VoiceProbe>;
  /** Speaks [text] in one of [engine]'s voices into PCM; one at a time, in order. */
  voiceSynth(text: string, engine: ReadAloudEngine, voiceId: string, speed: number): Promise<VoiceSynth>;
  /** Drops every utterance not yet answered, either engine's; they answer `interrupted`. */
  voiceInterrupt(): void;
  /** Fetches a voice or the dictation model under [key]; the error's words, or null. */
  voiceDownload(key: string, what: VoiceDownload): Promise<string | null>;
  voiceCancelDownload(key: string): void;
  /** Brings a warm whisper server up for [options]; false when it cannot. */
  whisperWarm(options: DictationOptions): Promise<boolean>;
  /** Transcribes a WAV on this machine; the text, or the error's words. */
  whisperTranscribe(wav: Uint8Array, options: DictationOptions): Promise<{ text: string } | { error: string }>;
  /** Transcribes a WAV with Apple Speech on this Mac; the text, or the error's words. */
  appleSpeechTranscribe(wav: Uint8Array): Promise<{ text: string } | { error: string }>;
  /** Appends a line to the read-aloud log. */
  ttsLog(message: string): void;
  /** Whether the microphone may be used, asking the OS the first time (macOS). */
  micAccess(): Promise<boolean>;
  /** A voice call's room on this computer's LiveKit server and a token for it, or that none is set up. App windows only. */
  voiceCallJoin(): Promise<VoiceCallJoin>;
  /** The call the window joined ended; its servers stop once none is left for a while. */
  voiceCallLeave(): void;
  /** Whether the voice call is on, and where its install or its servers stand. */
  voiceCallStatus(): Promise<VoiceCallStatus>;
  /** Saves the operator's choices: turning it on installs it, turning it off stops it. */
  voiceCallConfigure(patch: Partial<VoiceCallSettings>): Promise<VoiceCallStatus>;
  /** Saves the API key the call answers with (Claude's) or speaks with (ElevenLabs'), or forgets it with null. It is never read back. */
  voiceCallKey(key: string | null, service: VoiceCallKeyService): Promise<VoiceCallStatus>;
  /** Signs in to Claude through Anthropic's CLI in the browser when [start], else only looks again at whether one is signed in. */
  voiceCallSignIn(start: boolean): Promise<VoiceCallStatus>;
  /** Tries a failed install again. */
  voiceCallRetry(): Promise<VoiceCallStatus>;
  /** Turns the call off and deletes what its install fetched. */
  voiceCallRemove(): Promise<VoiceCallStatus>;
  /** Opens the OS's sound input settings, or its microphone privacy pane; false when no settings app was found. */
  openSoundSettings(pane: "sound" | "privacy"): Promise<boolean>;
  /** Runs an agent's browser request on this window's Browser page (or answers why not); the main process answers the engine, and the window with the same result. */
  browserControl(job: BrowserControlJob): Promise<BrowserControlResult>;
  /** The operator's Stop over the Browser (true), or Let it continue (false). */
  browserAgentStop(stopped: boolean): void;
  /** Lays the Browser's page out at its own size again, after an agent picked a device size. */
  browserViewportFit(webContentsId: number): void;
  /** Copies what the Browser page shows to the clipboard as an image; false when there was nothing to take. */
  browserCopyScreenshot(webContentsId: number): Promise<boolean>;
  /** Lets the operator click an element of the Browser page, or drag a box on it; null when they gave up. */
  browserPick(webContentsId: number): Promise<BrowserPick | null>;
  /** Ends a pick under way, which answers null. */
  browserPickEnd(webContentsId: number): void;
  /** Clears the Browser's cookies and site storage, or its cache, for every page in it. */
  browserClearData(what: "cookies" | "cache"): Promise<void>;
  /** Has the operator pick a cookie file they exported from their own browser and adds its cookies to the Browser's; null when they picked none. */
  browserImportCookies(pick: FilePick): Promise<BrowserCookieImport | null>;
  /** The overlay's state as it stands, for a Browser that mounts after the agent started. */
  browserActivity(): Promise<BrowserActivity>;
  /** The installed plugins. */
  plugins(): Promise<InstalledPlugin[]>;
  /** Installs a plugin from a `.zip` or a folder, over an older copy of it. */
  installPlugin(source: string): Promise<{ ok: true; plugin: InstalledPlugin } | { ok: false; reason: string }>;
  /** Installs a plugin from a git repo's [ref] (its default branch when unset), remembered so it can update and follow. */
  installPluginFromGit(url: string, ref?: string): Promise<{ ok: true; plugin: InstalledPlugin } | { ok: false; reason: string }>;
  /** Installs a git-installed plugin's newest commit, when there is one. */
  updatePluginFromGit(id: string): Promise<{ ok: true; updated: boolean } | { ok: false; reason: string }>;
  /** Pushes an installed plugin's files to the git repo [url] as one commit, and installs from there after. */
  publishPluginToGit(id: string, url: string, ref?: string): Promise<{ ok: true; commit: string } | { ok: false; reason: string }>;
  /** Whether a git-installed plugin's new commits install on their own. */
  setPluginFollow(id: string, on: boolean): Promise<void>;
  /** A full clone of a git-installed plugin's repo in [parent], for an agent to work in; reused when it is there. */
  checkoutPluginRepo(id: string, parent: string): Promise<{ ok: true; path: string } | { ok: false; reason: string }>;
  /** Uninstalls a plugin and deletes what it kept. */
  removePlugin(id: string): Promise<void>;
  setPluginEnabled(id: string, on: boolean): Promise<void>;
  /** Bundled plugins shipped with CommandSlate that are currently not installed. */
  removedBundledPlugins(): Promise<{ id: string; name: string }[]>;
  /** Clears the seeded state for any removed bundled plugins and seeds them again; returns restored ids. */
  restoreBundledPlugins(): Promise<string[]>;
  /** Holds a running plugin's frame document and gives the `cs-file:` address its frame loads it from; null when refused. */
  stagePluginDocument(id: string, html: string): Promise<string | null>;
  /** Holds the document every EChart frame loads (Apache ECharts and its page) and gives its `cs-file:` address; null when refused. */
  stageChartDocument(html: string): Promise<string | null>;
  /** Holds one Canvas frame's document (its bridge and a plugin's HTML) and gives its `cs-file:` address; null when refused. */
  stageCanvasDocument(html: string): Promise<string | null>;
  /** One of a plugin's calls on this process, held to its manifest. */
  pluginHost(id: string, call: PluginHostCall): Promise<PluginHostAnswer>;
  /** A plugin's answer to an agent's tool call. */
  answerPluginTool(requestId: string, result: PluginToolResult): Promise<void>;
  /** An image the operator picked or dropped for a plugin, as a data URL; null for anything that is not an image or is too large. */
  readPickedImage(path: string): Promise<string | null>;
  /** The workspace's added folders and the git repos found under its root and them, for `cs.repos.list`. */
  workspaceRepos(root: string | null, folders: string[]): Promise<WorkspaceRepo[]>;
  onEvent(listener: (event: BridgeEvent) => void): () => void;
}

export const CHANNEL = {
  openInBrowser: "cs:open-in-browser",
  saveDropped: "cs:save-dropped",
  status: "cs:status",
  machine: "cs:machine",
  pickFolders: "cs:pick-folders",
  pickFiles: "cs:pick-files",
  savePasted: "cs:save-pasted",
  dropPluginFile: "cs:drop-plugin-file",
  askPermission: "cs:ask-permission",
  openPermissionSettings: "cs:open-permission-settings",
  openFolder: "cs:open-folder",
  openInApps: "cs:open-in-apps",
  openIn: "cs:open-in",
  ask: "cs:ask",
  input: "cs:input",
  menu: "cs:menu",
  capture: "cs:capture",
  promptStash: "cs:prompt-stash",
  stashPrompt: "cs:stash-prompt",
  unstashPrompt: "cs:unstash-prompt",
  readEditable: "cs:read-editable",
  saveEditable: "cs:save-editable",
  unsavedEdits: "cs:unsaved-edits",
  readShown: "cs:read-shown",
  openShown: "cs:open-shown",
  saveShownCopy: "cs:save-shown-copy",
  sendToHost: "cs:send-to-host",
  copyFromHost: "cs:copy-from-host",
  forwardHostPort: "cs:forward-host-port",
  scratchPage: "cs:scratch-page",
  popOut: "cs:pop-out",
  dragOut: "cs:drag-out",
  putBack: "cs:put-back",
  popped: "cs:popped",
  pinWindow: "cs:pin-window",
  setMinWidth: "cs:set-min-width",
  postNotice: "cs:post-notice",
  starRepo: "cs:star-repo",
  ghStarStatus: "cs:gh-star-status",
  clearNotices: "cs:clear-notices",
  setBadge: "cs:set-badge",
  requestAttention: "cs:request-attention",
  appFocused: "cs:app-focused",
  appendDiagnostic: "cs:append-diagnostic",
  relayDiagnostic: "cs:relay-diagnostic",
  relayThreads: "cs:relay-threads",
  showDiagnostics: "cs:show-diagnostics",
  toWorkspace: "cs:to-workspace",
  revealDiagnosticsLog: "cs:reveal-diagnostics-log",
  windowDrags: "cs:window-drags",
  windowControls: "cs:window-controls",
  nativeAppearance: "cs:native-appearance",
  interfaceScale: "cs:interface-scale",
  windowButton: "cs:window-button",
  popupMenu: "cs:popup-menu",
  showContextMenu: "cs:show-context-menu",
  pendingUpdate: "cs:pending-update",
  installUpdate: "cs:install-update",
  updateEngine: "cs:update-engine",
  voiceProbe: "cs:voice-probe",
  voiceSynth: "cs:voice-synth",
  voiceInterrupt: "cs:voice-interrupt",
  voiceDownload: "cs:voice-download",
  voiceCancelDownload: "cs:voice-cancel-download",
  whisperWarm: "cs:whisper-warm",
  whisperTranscribe: "cs:whisper-transcribe",
  appleSpeechTranscribe: "cs:apple-speech-transcribe",
  ttsLog: "cs:tts-log",
  micAccess: "cs:mic-access",
  voiceCallJoin: "cs:voice-call-join",
  voiceCallLeave: "cs:voice-call-leave",
  voiceCallStatus: "cs:voice-call-status",
  voiceCallConfigure: "cs:voice-call-configure",
  voiceCallKey: "cs:voice-call-key",
  voiceCallSignIn: "cs:voice-call-sign-in",
  voiceCallRetry: "cs:voice-call-retry",
  voiceCallRemove: "cs:voice-call-remove",
  openSoundSettings: "cs:open-sound-settings",
  browserControl: "cs:browser-control",
  browserAgentStop: "cs:browser-agent-stop",
  browserViewportFit: "cs:browser-viewport-fit",
  browserCopyScreenshot: "cs:browser-copy-screenshot",
  browserPick: "cs:browser-pick",
  browserPickEnd: "cs:browser-pick-end",
  browserClearData: "cs:browser-clear-data",
  browserImportCookies: "cs:browser-import-cookies",
  browserActivity: "cs:browser-activity",
  plugins: "cs:plugins",
  installPlugin: "cs:plugin-install",
  installPluginFromGit: "cs:plugin-install-git",
  updatePluginFromGit: "cs:plugin-update-git",
  publishPluginToGit: "cs:plugin-publish-git",
  setPluginFollow: "cs:plugin-follow",
  checkoutPluginRepo: "cs:plugin-checkout",
  removePlugin: "cs:plugin-remove",
  setPluginEnabled: "cs:plugin-enable",
  removedBundledPlugins: "cs:plugin-removed-bundled",
  restoreBundledPlugins: "cs:plugin-restore-bundled",
  stagePluginDocument: "cs:plugin-stage-document",
  stageChartDocument: "cs:chart-stage-document",
  stageCanvasDocument: "cs:canvas-stage-document",
  pluginHost: "cs:plugin-host",
  answerPluginTool: "cs:plugin-answer-tool",
  readPickedImage: "cs:plugin-read-picked-image",
  workspaceRepos: "cs:workspace-repos",
  environments: "cs:environments",
  pairEnvironment: "cs:environment-pair",
  renameEnvironment: "cs:environment-rename",
  removeEnvironment: "cs:environment-remove",
  reconnectEnvironment: "cs:environment-reconnect",
  nearbyEnvironments: "cs:environment-nearby",
  beginNearbyPairing: "cs:environment-nearby-begin",
  confirmNearbyPairing: "cs:environment-nearby-confirm",
  cancelNearbyPairing: "cs:environment-nearby-cancel",
  sshHosts: "cs:environment-ssh-hosts",
  addSshTarget: "cs:environment-ssh-add",
  phone: "cs:phone",
  localNetworkAccess: "cs:local-network-access",
  loginItem: "cs:login-item",
  setLoginItem: "cs:login-item-set",
  backgroundService: "cs:background-service",
  setBackgroundService: "cs:background-service-set",
  spaceEnvironmentDefaults: "cs:environment-space-defaults",
  setSpaceEnvironmentDefault: "cs:environment-set-space-default",
  event: "cs:event",
} as const;
