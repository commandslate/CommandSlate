// The agent's `browser_*` tools as this client sees them: the engine's
// `browserControl` notice, the `browserControlResult` it is answered with, and
// what the window hands the main process to drive its Browser.
import type { BrowserControlCall, BrowserControlOutcome, BrowserControlReply, BrowserControlResultRequest } from "../engine/wire.ts";

/** One request, as the engine forwards it from the pane's file. */
export type BrowserControlRequest = BrowserControlCall;

/** The answer; absent fields are left out, not null. */
export type BrowserControlResult = BrowserControlOutcome;

/** Engine to window: an agent asks its thread's Browser to act. */
export type BrowserControlNotice = BrowserControlReply;

/** Window to engine: the answer, which the engine writes to the pane's result file. */
export type { BrowserControlResultRequest };

export const isBrowserControlNotice = (reply: { type: string }): reply is BrowserControlNotice =>
  reply.type === "browserControl" && typeof (reply as Partial<BrowserControlNotice>).request?.requestId === "string";

/** What the operator pointed at on a Browser page, for a chat. Every word of it is the page's own. */
export type BrowserPick = {
  url: string;
  title: string;
  /** A box was dragged out: the element is the smallest around it. */
  region: boolean;
  /** Its role and name, as the driver's snapshot says them. */
  element: string;
  /** A CSS selector; ` >>> ` steps into a shadow root or a frame. */
  selector: string;
  text: string;
  /** Its markup, cut short, with no hidden or password values. */
  html: string;
  styles: string;
  /** What was picked, in the viewport's CSS pixels. */
  box: { x: number; y: number; width: number; height: number };
  viewport: { width: number; height: number };
  /** A PNG of it and a little around it, when one could be taken. */
  picture: Uint8Array | null;
};

/**
 * What the window hands the main process for one request: the Browser page
 * to drive, or why there is none. The main process answers the engine.
 */
export type BrowserControlJob = BrowserControlNotice & {
  /** The Browser's page, when one is up in the asking window. */
  webContentsId: number | null;
  /** Why this window has no Browser for the thread, in one sentence for the agent. */
  unavailable?: string;
  /** The Browser is open but has no page in it yet. */
  empty?: boolean;
  /** Why the window refused the request itself (a `tabs` change naming no such tab), in one sentence for the agent. */
  refused?: string;
  /** The thread's tabs as the window has them, for a `tabs` answer; the active one is the page driven. */
  tabs?: { id: string; active: boolean; url: string | null; title?: string }[];
  /** For `tabs`: what the window changed (opened, selected, closed), in a sentence for the agent. */
  tabNote?: string;
  /** For `tabs`: the window opened a new tab on this page, which the driver waits for. */
  opened?: string;
  /** For `sizes`: the Sizes canvas the window opened, each frame's page (null when it never came up) or why it did not load. */
  sizes?: { url: string; frames: SizesFrameJob[] };
  /** While the Sizes canvas is up: the frame [webContentsId] is (the agent's `frame`, or the first), named back in the answer. */
  frame?: { id: string; size: string };
  /** A paired computer's thread (brw2): the answer goes to its engine, and workspaceDir is its folder there. */
  environmentId?: string;
};

/** One frame of an agent's `sizes` request: its id (which the other browser tools' `frame` takes), its size, and its page in the window. */
export type SizesFrameJob = { frame: string; size: string; width: number; height: number; webContentsId: number | null; failure?: string };

/** What the Browser draws over its page while an agent drives it; the main process sends it whole on every change. */
export type BrowserActivity = {
  /** An action ran in the last few seconds. */
  driving: boolean;
  /** The operator pressed Stop; actions are refused until they let it continue. */
  stopped: boolean;
  label: string | null;
  /** Where the agent's pointer is, in the page's CSS pixels. */
  cursor: { x: number; y: number; drag: boolean } | null;
  /** The page's width in CSS pixels when the cursor or focus was placed, to map them onto the element. */
  viewportWidth: number;
  /** Goes up by one per click, so each click ripples once. */
  clicks: number;
  clickCount: number;
  /** The field being typed into, [x, y, width, height] in CSS pixels. */
  focus: [number, number, number, number] | null;
  /** The device size the agent laid the page out at ("phone", "800x600"); null when it fills the Browser. */
  viewport: string | null;
  /** While [viewport] is set: the scale the page is drawn at, from the top-left, to fit the Browser. */
  viewportScale: number;
};

export const IDLE_ACTIVITY: BrowserActivity = {
  driving: false,
  stopped: false,
  label: null,
  cursor: null,
  viewportWidth: 0,
  clicks: 0,
  clickCount: 1,
  focus: null,
  viewportScale: 1,
  viewport: null,
};
