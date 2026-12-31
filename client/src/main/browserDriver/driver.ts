// One agent action against the Browser's page. Input is trusted: CDP's Input domain,
// never events made in script.
import { statSync } from "node:fs";
import { basename, isAbsolute } from "node:path";

import { nativeImage } from "electron";

import { toUrl } from "../../renderer/browser/_lib/address.ts";
import type { BrowserControlJob, BrowserControlRequest, BrowserControlResult } from "../../shared/browserControl.ts";
import { GLIDE_MS, type AgentActivity } from "./activity.ts";
import { readConsole, CONSOLE_LIMIT } from "./buffers.ts";
import { chordForChar, keyDown, keyUp, modifierMask, parseKeyChord } from "./keys.ts";
import { ScriptError, type DialogSeen, type PageSession } from "./page.ts";
import * as js from "./scripts.ts";
import { parseViewport } from "./viewport.ts";

export const ACTIONS = new Set(["tabs", "navigate", "viewport", "snapshot", "click", "hover", "drag", "console", "network", "upload", "type", "key", "scroll", "screenshot", "eval", "wait", "sizes"]);

export const STOPPED_MESSAGE =
  "The operator pressed Stop on the browser. Do not use the browser tools again until they ask you to - tell them where you got to and ask how they want to go on.";

export const EMPTY_MESSAGE = "The browser tab is empty. Open a page first with browser_act navigate.";

const DEFAULT_SNAPSHOT_ITEMS = 250;
const MAX_SNAPSHOT_ITEMS = 1500;
const MAX_EVAL_CHARS = 20_000;
const INPUT_SETTLE_MS = 250;
const QUIET_FOR_MS = 300;
const QUIET_CAP_MS = 1_500;
const DIALOG_ARM_MS = 30_000;

/** The widest a full screenshot is, in pixels: a CSS pixel each up to here, so it costs few tokens and a click's x/y is a CSS pixel. */
const SCREENSHOT_MAX_WIDTH = 1280;

/** The tab a window that sent no tab list has: one, the page driven. */
const TAB_ID = "tab-1";

/** Actions that can make the page open an alert, confirm or prompt. */
const DIALOG_ACTIONS = new Set(["click", "drag", "type", "key", "eval", "upload", "wait"]);

class ActionFailure extends Error {}
class Stopped extends Error {}

type Point = { x: number; y: number };
type Target = { point: Point; description: string; ref: string | null };

/** What the driver remembers of a page between actions. */
type Memo = { scale: number; viewportWidth: number };
const memos = new WeakMap<PageSession, Memo>();

const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, Math.max(0, ms)));
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown): string => (typeof v === "string" ? v.trim() : "");
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

function clampInt(value: unknown, fallback: number, min: number, max: number): number {
  const v = typeof value === "number" && Number.isFinite(value) ? Math.trunc(value) : fallback;
  return v < min ? min : v > max ? max : v;
}

export class Driver {
  private readonly memo: Memo;
  /** Set once this request has been answered early (late or Stop): the rest of the action must not reach the page. */
  private abandoned = false;

  constructor(
    private readonly page: PageSession,
    private readonly activity: AgentActivity,
    /** The window's tabs and what it changed for a `tabs` request; the page is the active tab's. */
    private readonly window: Pick<BrowserControlJob, "tabs" | "tabNote" | "opened"> = {},
  ) {
    let memo = memos.get(page);
    if (!memo) memos.set(page, (memo = { scale: 1, viewportWidth: 0 }));
    this.memo = memo;
  }

  private get contents() {
    return this.page.contents;
  }

  /** Answers [request]; never throws. Stop cuts it short with `stopped`. */
  async run(request: BrowserControlRequest): Promise<BrowserControlResult> {
    if (this.activity.stopped) return this.stoppedResult(request);
    const deadline = Date.now() + request.timeoutSeconds * 1000;
    // A hung page would hold the agent until the relay gives up; the workspace answers first, with the reason.
    const budget = deadline - Date.now() + 3_000;
    let forget = () => {};
    const stopped = new Promise<"stopped">((done) => (forget = this.activity.onStop(() => done("stopped"))));
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<"late">((done) => (timer = setTimeout(() => done("late"), budget)));
    try {
      const outcome = await Promise.race([this.runAction(request, deadline), stopped, late]);
      if (outcome !== "stopped" && outcome !== "late") return outcome;
      this.abandoned = true;
      if (outcome === "stopped") return this.stoppedResult(request);
      const dismissed = await this.page.dismissDialog();
      return this.fail(
        request,
        dismissed
          ? "A dialog on the page was holding it, and has been dismissed. Snapshot the page and try again."
          : `The page stopped answering within ${request.timeoutSeconds}s. It may be busy, or showing a dialog only the operator can close - take a browser_read screenshot, or ask the operator to look at the browser.`,
      );
    } finally {
      forget();
      clearTimeout(timer);
    }
  }

  private async runAction(request: BrowserControlRequest, deadline: number): Promise<BrowserControlResult> {
    const p = request.params ?? {};
    let arming: number | null = null;
    try {
      const guarded = DIALOG_ACTIONS.has(request.action);
      if (guarded) arming = this.page.armDialogs(DIALOG_ARM_MS, str(p.dialog).toLowerCase() === "accept", typeof p.dialog_text === "string" ? p.dialog_text : null);
      const result = await this.dispatch(request, p, deadline);
      return guarded ? this.withDialogs(result) : result;
    } catch (error) {
      if (error instanceof Stopped) return this.stoppedResult(request);
      if (error instanceof ActionFailure) return this.withDialogs(this.fail(request, error.message));
      return this.fail(request, `The browser action failed: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      if (arming !== null) this.page.disarmDialogs(arming);
    }
  }

  private dispatch(request: BrowserControlRequest, p: Record<string, unknown>, deadline: number): Promise<BrowserControlResult> {
    switch (request.action) {
      case "tabs":
        return this.tabs(request, deadline);
      case "navigate":
        return this.navigate(request, p, deadline);
      case "viewport":
        return this.viewport(request, p);
      case "snapshot":
        return this.snapshot(request, p);
      case "click":
        return this.click(request, p, deadline);
      case "hover":
        return this.hover(request, p);
      case "drag":
        return this.drag(request, p, deadline);
      case "console":
        return Promise.resolve(this.consoleRead(request, p));
      case "network":
        return Promise.resolve(this.networkRead(request, p));
      case "upload":
        return this.upload(request, p, deadline);
      case "type":
        return this.type(request, p, deadline);
      case "key":
        return this.key(request, p, deadline);
      case "scroll":
        return this.scroll(request, p);
      case "screenshot":
        return this.screenshot(request, p);
      case "eval":
        return this.evaluate(request, p);
      case "wait":
        return this.wait(request, p, deadline);
      default:
        return Promise.resolve(this.fail(request, `Unknown browser action "${request.action}".`));
    }
  }

  // ---- tabs, navigation, viewport

  /** The window's tabs, the active one read off its page, which is newer than what the window last heard. */
  private tabList(): Record<string, unknown>[] {
    const title = this.contents.getTitle();
    const here = { url: this.contents.getURL() || null, ...(title && { title }) };
    const tabs = this.window.tabs ?? [{ id: TAB_ID, active: true, url: null }];
    return tabs.map((tab) => (tab.active ? { id: tab.id, active: true, ...here } : tab));
  }

  /** The window has already opened, selected or closed tabs; this waits for a new tab's page and lists them. */
  private async tabs(request: BrowserControlRequest, deadline: number): Promise<BrowserControlResult> {
    const { opened, tabNote } = this.window;
    let failure: string | null = null;
    if (opened) {
      this.activity.touch(`Opening ${opened}`);
      // The new tab's page is already on its way there; this only waits for it.
      failure = await this.load(null, deadline, () => undefined);
    }
    const message = [tabNote, failure !== null && `The page did not load. ${failure}`.trim()].filter(Boolean).join(" ") || undefined;
    return { ...this.ok(request, { message, data: { tabs: this.tabList() } }), ...(failure !== null && { status: "failed" as const }) };
  }

  /** Loads [url] unless the page is already on its way there; the load's failure, if it failed. */
  private async load(url: string | null, deadline: number, go?: () => void): Promise<string | null> {
    let failure: string | null = null;
    const failed = (_: unknown, code: number, description: string, _url: string, mainFrame: boolean) => {
      if (mainFrame && code !== -3) failure = description || `error ${code}`;
    };
    this.contents.on("did-fail-load", failed);
    try {
      if (go) go();
      else if (url && !(this.contents.getURL() === url && this.contents.isLoading())) void this.contents.loadURL(url).catch(() => undefined);
      await sleep(200);
      while (this.contents.isLoading() && Date.now() < deadline) {
        this.checkGoing();
        await sleep(100);
      }
      return failure;
    } finally {
      this.contents.off("did-fail-load", failed);
    }
  }

  private async navigate(request: BrowserControlRequest, p: Record<string, unknown>, deadline: number): Promise<BrowserControlResult> {
    const to = str(p.url);
    if (!to) return this.fail(request, "url is required - a page, or back, forward, reload.");
    const word = to.toLowerCase();
    const history = this.contents.navigationHistory;
    let failure: string | null;
    if (word === "back" || word === "forward" || word === "reload") {
      this.activity.touch(word === "back" ? "Going back" : word === "forward" ? "Going forward" : "Reloading");
      failure = await this.load(null, deadline, () => {
        if (word === "back" && history.canGoBack()) history.goBack();
        else if (word === "forward" && history.canGoForward()) history.goForward();
        else if (word === "reload") this.contents.reload();
      });
    } else {
      const url = toUrl(to);
      if (!url) return this.fail(request, `"${to}" is not an http(s) URL.`);
      this.activity.touch(`Opening ${to}`);
      failure = await this.load(url, deadline);
    }
    const loading = this.contents.isLoading();
    return {
      ...this.ok(request, {
        message: failure !== null ? `The page did not load. ${failure}`.trim() : loading ? "Still loading when the wait ran out - snapshot it in a moment." : "Loaded.",
      }),
      ...(failure !== null && { status: "failed" as const }),
    };
  }

  private async viewport(request: BrowserControlRequest, p: Record<string, unknown>): Promise<BrowserControlResult> {
    const parsed = parseViewport(p.preset, p.width, p.height);
    if ("error" in parsed) return this.fail(request, parsed.error);
    const chosen = parsed.viewport;
    this.activity.touch(chosen ? `Laying the page out at ${chosen.name}` : "Fitting the page to the panel");
    await this.page.send("Emulation.clearDeviceMetricsOverride");
    let scale = 1;
    if (chosen) {
      // The cleared size only shows after a relayout; read sooner, it is still the last device size.
      await sleep(100);
      // Drawn smaller when the Browser is smaller than the size, so all of it shows.
      const natural = await this.viewportSize();
      scale = Math.min(1, natural.x / chosen.width, natural.y / chosen.height);
      // The override is measured before the page's zoom, which follows the interface scale.
      const zoom = this.contents.getZoomFactor();
      await this.page.send("Emulation.setDeviceMetricsOverride", { width: Math.round(chosen.width * zoom), height: Math.round(chosen.height * zoom), deviceScaleFactor: 0, mobile: false, scale });
    }
    this.activity.setViewport(chosen?.name ?? null, scale);
    // The page relayouts on the next frame; a snapshot right after this must see the new width.
    await sleep(250);
    return this.ok(request, {
      data: { viewport: chosen?.name ?? "fit", ...(chosen && { width: Math.round(chosen.width), height: Math.round(chosen.height) }) },
      message: chosen
        ? `The page is laid out at ${Math.round(chosen.width)}x${Math.round(chosen.height)} CSS pixels. Screenshot or snapshot it to see the result.`
        : "The page fills the panel again.",
    });
  }

  // ---- reading

  private async snapshot(request: BrowserControlRequest, p: Record<string, unknown>): Promise<BrowserControlResult> {
    const maxItems = clampInt(p.max_items, DEFAULT_SNAPSHOT_ITEMS, 1, MAX_SNAPSHOT_ITEMS);
    this.activity.touch("Reading the page");
    const raw = await this.page.inWorld(
      js.snapshotScript({ maxItems, query: str(p.query), includeText: p.include_text === true, viewportOnly: p.viewport_only === true, withText: p.interactive_only !== true }),
    );
    if (!isRecord(raw)) throw new ActionFailure("The page did not answer. It may still be loading - try again in a moment.");
    const count = num(raw.count) ?? 0;
    const texts = num(raw.texts) ?? 0;
    return this.ok(request, {
      url: typeof raw.url === "string" ? raw.url : undefined,
      title: typeof raw.title === "string" ? raw.title : undefined,
      message:
        `${count} element${count === 1 ? "" : "s"} to act on` +
        (raw.truncated === true ? " (truncated - raise max_items, or pass a query)" : "") +
        (texts > 0 ? `, ${texts} line${texts === 1 ? "" : "s"} of text and headings` : "") +
        (raw.textTruncated === true ? " (text cut short - pass query or include_text to read more)" : "") +
        ".",
      data: { snapshot: raw.text, viewport: raw.viewport, ...(raw.pageText != null && { pageText: raw.pageText }) },
    });
  }

  private consoleRead(request: BrowserControlRequest, p: Record<string, unknown>): BrowserControlResult {
    const read = readConsole(this.page.console, { errorsOnly: p.errors_only === true, pattern: str(p.pattern), limit: clampInt(p.limit, 100, 1, CONSOLE_LIMIT) });
    if ("error" in read) throw new ActionFailure(read.error);
    return this.ok(request, { message: read.message, data: { console: read.console } });
  }

  private networkRead(request: BrowserControlRequest, p: Record<string, unknown>): BrowserControlResult {
    const raw = this.page.network.read({ pattern: str(p.url_pattern), limit: clampInt(p.limit, 100, 1, 500), failedOnly: p.failed_only === true });
    return this.ok(request, {
      message: `${raw.count} request${raw.count === 1 ? "" : "s"} since this page loaded${raw.shown !== raw.count ? `, showing ${raw.shown}` : ""}.`,
      data: { network: raw.text },
    });
  }

  private async screenshot(request: BrowserControlRequest, p: Record<string, unknown>): Promise<BrowserControlResult> {
    this.activity.touch("Looking at the page");
    const region = p.region;
    if (Array.isArray(region) && region.length === 4 && region.every((v) => typeof v === "number")) {
      // The region is in the last screenshot's pixels, like a click's x/y.
      const v = (region as number[]).map((n) => n / this.memo.scale);
      const left = Math.min(v[0]!, v[2]!);
      const top = Math.min(v[1]!, v[3]!);
      const width = Math.abs(v[2]! - v[0]!);
      const height = Math.abs(v[3]! - v[1]!);
      if (width < 4 || height < 4) throw new ActionFailure("region is [x0, y0, x1, y1] in the last screenshot's pixels, and must be at least a few pixels each way.");
      return this.zoomed(request, { x: left, y: top, width, height });
    }
    const size = await this.viewportSize();
    const shot = await this.page.send("Page.captureScreenshot", { format: "png", captureBeyondViewport: false });
    if (typeof shot?.data !== "string") throw new ActionFailure("This browser cannot take a screenshot here. Use browser_read snapshot to read the page instead.");
    let image = nativeImage.createFromBuffer(Buffer.from(shot.data, "base64"));
    const want = Math.max(1, Math.round(Math.min(size.x, SCREENSHOT_MAX_WIDTH)));
    if (image.getSize().width > want) image = image.resize({ width: want, quality: "good" });
    const { width, height } = image.getSize();
    const scale = size.x > 0 ? width / size.x : 1;
    this.memo.scale = scale;
    return this.ok(request, {
      message: `Screenshot of the visible part of the page, ${width}x${height}. Click a point on it with browser_act click x/y in these image pixels.`,
      data: { width, height, scale },
      image: image.toPNG().toString("base64"),
    });
  }

  /** A close-up of part of the page at a higher scale; the click scale is unchanged. */
  private async zoomed(request: BrowserControlRequest, clip: { x: number; y: number; width: number; height: number }): Promise<BrowserControlResult> {
    // Magnified to about 1200px wide, clamped to 1x-4x.
    const zoom = Math.min(4, Math.max(1, 1200 / clip.width));
    const shot = await this.page.send("Page.captureScreenshot", { format: "png", clip: this.page.clipOf(clip, zoom) });
    if (typeof shot?.data !== "string") throw new ActionFailure("This browser cannot take a screenshot here. Use browser_read snapshot to read the page instead.");
    let image = nativeImage.createFromBuffer(Buffer.from(shot.data, "base64"));
    const want = Math.round(clip.width * zoom);
    if (image.getSize().width > want) image = image.resize({ width: want, quality: "good" });
    const { width, height } = image.getSize();
    return this.ok(request, {
      message: `Close-up of that region, ${width}x${height}. Coordinates for clicks still come from the full screenshot, not this one.`,
      data: { width, height },
      image: image.toPNG().toString("base64"),
    });
  }

  private async evaluate(request: BrowserControlRequest, p: Record<string, unknown>): Promise<BrowserControlResult> {
    const code = str(p.code);
    this.activity.touch("Running a script on the page");
    if (!code) throw new ActionFailure("code is required.");
    // A bare expression first (as a function body it returns undefined), then the code as written. Only a
    // parse error falls through, and nothing ran then, so the code never runs twice. Always tried: code
    // can name "return" and still be an expression (a selector, a function inside it).
    let raw: unknown = null;
    try {
      raw = await this.page.inPage(js.evalWrapper(`return (\n${code}\n);`));
    } catch (error) {
      if (!(error instanceof ScriptError)) throw error;
      raw = null;
    }
    if (raw === null) {
      try {
        raw = await this.page.inPage(js.evalWrapper(code));
      } catch (error) {
        if (error instanceof ScriptError) throw new ActionFailure(`The script did not parse: ${error.message}`);
        throw error;
      }
    }
    if (!isRecord(raw)) throw new ActionFailure("The page did not answer.");
    if (raw.ok !== true) throw new ActionFailure(`The script threw: ${String(raw.error)}`);
    let encoded: string;
    try {
      encoded = typeof raw.value === "string" ? raw.value : (JSON.stringify(raw.value) ?? "null");
    } catch {
      encoded = String(raw.value);
    }
    const truncated = encoded.length > MAX_EVAL_CHARS;
    if (truncated) encoded = encoded.slice(0, MAX_EVAL_CHARS);
    return this.ok(request, { message: truncated ? "Result truncated." : undefined, data: { result: encoded, truncated } });
  }

  private async wait(request: BrowserControlRequest, p: Record<string, unknown>, deadline: number): Promise<BrowserControlResult> {
    const text = str(p.text);
    const selector = str(p.selector);
    const gone = p.gone === true;
    this.activity.touch("Waiting for the page");
    if (!text && !selector) {
      const seconds = clampInt(p.seconds, 1, 0, 60);
      await sleep(Math.min(seconds * 1000, deadline - Date.now()));
      await this.settle(deadline);
      return this.ok(request, { message: "Waited." });
    }
    const what = text ? `the text "${text}"` : `"${selector}"`;
    const probe = js.waitProbeScript(text, selector);
    while (Date.now() < deadline) {
      this.checkGoing();
      if (!this.contents.isLoading()) {
        const raw = await this.page.inWorld(probe).catch(() => null);
        if (isRecord(raw) && typeof raw.error === "string") throw new ActionFailure(raw.error);
        if (isRecord(raw) && typeof raw.found === "boolean" && raw.found !== gone) {
          return this.ok(request, { message: gone ? `${what} is gone.` : `Found ${what}.` });
        }
      }
      await sleep(250);
    }
    throw new ActionFailure(gone ? `${what} was still on the page when the wait ran out.` : `${what} did not appear before the wait ran out.`);
  }

  // ---- input

  /** Throws once the operator has pressed Stop, or this request was answered without it. */
  private checkGoing(): void {
    if (this.activity.stopped || this.abandoned) throw new Stopped();
  }

  /** One trusted input event; refused once the operator has pressed Stop or the request was given up. */
  private async input(method: string, params: Record<string, unknown>): Promise<void> {
    this.checkGoing();
    await this.page.send(method, params);
  }

  private mouse(type: string, at: Point, extra: Record<string, unknown> = {}): Promise<void> {
    return this.input("Input.dispatchMouseEvent", { type, x: at.x, y: at.y, ...extra });
  }

  private async click(request: BrowserControlRequest, p: Record<string, unknown>, deadline: number): Promise<BrowserControlResult> {
    const button = p.button === "right" ? "right" : p.button === "middle" ? "middle" : "left";
    const clicks = p.double === true ? 2 : clampInt(p.clicks, 1, 1, 3);
    const before = this.contents.getURL();
    const target = await this.target(p, { refuseCovered: p.force !== true });
    const modifiers = modifierMask(p.modifiers);
    this.activity.touch(`Clicking ${target.description}`);
    await this.glideTo(target.point);
    await this.mouse("mouseMoved", target.point, { modifiers });
    const mask = button === "right" ? 2 : button === "middle" ? 4 : 1;
    for (let i = 1; i <= clicks; i++) {
      await this.mouse("mousePressed", target.point, { button, buttons: mask, clickCount: i, modifiers });
      await this.mouse("mouseReleased", target.point, { button, buttons: 0, clickCount: i, modifiers });
    }
    this.activity.click(clicks);
    await this.settle(deadline);
    const after = this.contents.getURL();
    const navigated = !!before && !!after && after !== before;
    const times = clicks === 2 ? " (double-click)" : clicks === 3 ? " (triple-click)" : "";
    return this.ok(request, {
      message: `Clicked ${target.description}${times}${button === "left" ? "" : ` with the ${button} button`}${navigated ? ". The tab navigated." : "."}`,
      data: { navigated, trusted: true },
    });
  }

  private async hover(request: BrowserControlRequest, p: Record<string, unknown>): Promise<BrowserControlResult> {
    const target = await this.target(p, { refuseCovered: false });
    this.activity.touch(`Pointing at ${target.description}`);
    await this.glideTo(target.point);
    await this.mouse("mouseMoved", target.point);
    await sleep(INPUT_SETTLE_MS);
    return this.ok(request, {
      message: `The pointer is over ${target.description}. Snapshot again to see a menu or tooltip it opened.`,
      data: { trusted: true },
    });
  }

  private async drag(request: BrowserControlRequest, p: Record<string, unknown>, deadline: number): Promise<BrowserControlResult> {
    const from = await this.target(p, { refuseCovered: false });
    const to = await this.target({ ref: p.to_ref, x: p.to_x, y: p.to_y }, { refuseCovered: false, scroll: false, role: "drop target" });
    this.activity.touch(`Dragging ${from.description} to ${to.description}`);
    await this.glideTo(from.point);
    // HTML drag and drop starts no OS drag under CDP, so the drag is caught and played as drag events.
    let dragData: unknown = null;
    const caught = (_: unknown, method: string, params: Record<string, unknown>) => {
      if (method === "Input.dragIntercepted") dragData = params.data;
    };
    this.contents.debugger.on("message", caught);
    await this.page.send("Input.setInterceptDrags", { enabled: true }).catch(() => undefined);
    try {
      const left = { button: "left", clickCount: 1 };
      await this.mouse("mouseMoved", from.point);
      await this.mouse("mousePressed", from.point, { ...left, buttons: 1 });
      const steps = 12;
      let entered = false;
      for (let i = 1; i <= steps; i++) {
        const at = { x: from.point.x + ((to.point.x - from.point.x) * i) / steps, y: from.point.y + ((to.point.y - from.point.y) * i) / steps };
        this.activity.moveTo(at.x, at.y, this.memo.viewportWidth, true);
        // Plain mouse moves until the page starts a drag; from then on, drag events.
        if (!dragData) await this.mouse("mouseMoved", at, { ...left, buttons: 1 });
        else {
          await this.input("Input.dispatchDragEvent", { type: entered ? "dragOver" : "dragEnter", x: at.x, y: at.y, data: dragData });
          entered = true;
        }
        await sleep(30);
      }
      if (dragData) {
        if (!entered) await this.input("Input.dispatchDragEvent", { type: "dragEnter", x: to.point.x, y: to.point.y, data: dragData });
        await this.input("Input.dispatchDragEvent", { type: "dragOver", x: to.point.x, y: to.point.y, data: dragData });
        await this.input("Input.dispatchDragEvent", { type: "drop", x: to.point.x, y: to.point.y, data: dragData });
      }
      await this.mouse("mouseReleased", to.point, { ...left, buttons: 0 });
    } catch (error) {
      if (error instanceof Stopped) throw error;
      throw new ActionFailure("The drag did not go through.");
    } finally {
      this.contents.debugger.off("message", caught);
      await this.page.send("Input.setInterceptDrags", { enabled: false }).catch(() => undefined);
    }
    this.activity.moveTo(to.point.x, to.point.y, this.memo.viewportWidth);
    await this.settle(deadline);
    return this.ok(request, { message: `Dragged ${from.description} to ${to.description}.` });
  }

  private async type(request: BrowserControlRequest, p: Record<string, unknown>, deadline: number): Promise<BrowserControlResult> {
    const text = typeof p.text === "string" ? p.text : "";
    const ref = str(p.ref) || null;
    const clear = p.clear !== false;
    this.activity.touch(text ? `Typing "${text.length <= 24 ? text : `${text.slice(0, 23)}...`}"` : "Clearing a field");
    // Focus (and clear, and set a <select>) first; with no ref the text goes to the focused element.
    await this.page.send("Emulation.setFocusEmulationEnabled", { enabled: true }).catch(() => undefined);
    const prepared = await this.page.inWorld(js.prepareTypingScript({ ref, clear: clear && ref !== null, text }));
    if (!isRecord(prepared)) throw new ActionFailure("The page did not answer.");
    if (typeof prepared.error === "string") throw new ActionFailure(prepared.error);
    this.showField(prepared);
    if (typeof prepared.x === "number" && typeof prepared.y === "number") await this.glideTo({ x: prepared.x, y: prepared.y });
    if (typeof prepared.selected === "string") {
      this.activity.click();
      return this.ok(request, { message: `Selected "${prepared.selected}".`, data: { trusted: false } });
    }
    if (text) {
      if (p.per_key === true) {
        for (const char of text) {
          const chord = chordForChar(char);
          if (!chord) continue;
          await this.input("Input.dispatchKeyEvent", keyDown(chord));
          await this.input("Input.dispatchKeyEvent", keyUp(chord));
        }
      } else {
        await this.input("Input.insertText", { text });
      }
    }
    const submit = p.submit === true;
    if (submit) await this.pressKey("Enter", 1);
    await this.settle(deadline);
    const target = typeof prepared.description === "string" ? prepared.description : "the focused element";
    return this.ok(request, {
      message: `${text ? `Typed ${plural(text.length, "character")} into` : "Cleared"} ${target}${submit ? " and pressed Enter" : ""}.`,
      data: { trusted: true },
    });
  }

  private async key(request: BrowserControlRequest, p: Record<string, unknown>, deadline: number): Promise<BrowserControlResult> {
    const keys = str(p.keys);
    if (!keys) throw new ActionFailure('keys is required, e.g. "Enter", "Tab", "Escape", "ctrl+a".');
    const count = clampInt(p.count, 1, 1, 50);
    const ref = str(p.ref);
    this.activity.touch(`Pressing ${keys}`);
    if (ref) {
      await this.page.send("Emulation.setFocusEmulationEnabled", { enabled: true }).catch(() => undefined);
      const focused = await this.page.inWorld(js.prepareTypingScript({ ref, clear: false, text: "", focusOnly: true }));
      if (isRecord(focused) && typeof focused.error === "string") throw new ActionFailure(focused.error);
      if (isRecord(focused)) this.showField(focused);
    }
    await this.pressKey(keys, count);
    await this.settle(deadline);
    return this.ok(request, { message: `Pressed ${keys}${count > 1 ? ` ${count} times` : ""}.`, data: { trusted: true } });
  }

  private async pressKey(chord: string, count: number): Promise<void> {
    const parsed = parseKeyChord(chord);
    if (!parsed) {
      throw new ActionFailure(
        `Could not read the key "${chord}". Use names like Enter, Tab, Escape, Backspace, ArrowDown, PageDown, F5, a single character, or a chord like ctrl+a or shift+Tab.`,
      );
    }
    for (let i = 0; i < count; i++) {
      await this.input("Input.dispatchKeyEvent", keyDown(parsed));
      await this.input("Input.dispatchKeyEvent", keyUp(parsed));
    }
  }

  private async scroll(request: BrowserControlRequest, p: Record<string, unknown>): Promise<BrowserControlResult> {
    const ref = str(p.ref);
    const direction = str(p.direction).toLowerCase();
    this.activity.touch("Scrolling");
    this.activity.clearFocus();
    if (!direction) {
      if (!ref) throw new ActionFailure("Give a direction (up, down, left, right), or a ref to scroll into view.");
      const located = await this.locate(ref);
      return this.ok(request, { message: `Scrolled ${located.description} into view.`, data: await this.scrollState() });
    }
    const amount = clampInt(p.amount, 600, 1, 20_000);
    const delta: Record<string, [number, number]> = { up: [0, -amount], down: [0, amount], left: [-amount, 0], right: [amount, 0] };
    const d = delta[direction];
    if (!d) throw new ActionFailure(`direction must be up, down, left or right, not "${direction}".`);
    const where = ref ? (await this.locate(ref, false)).point : await this.viewportCentre();
    await this.glideTo(where);
    await this.mouse("mouseWheel", where, { deltaX: d[0], deltaY: d[1] });
    await sleep(250);
    return this.ok(request, { message: `Scrolled ${direction} ${amount}px.`, data: await this.scrollState() });
  }

  private async upload(request: BrowserControlRequest, p: Record<string, unknown>, deadline: number): Promise<BrowserControlResult> {
    const ref = str(p.ref);
    const paths = Array.isArray(p.paths) ? p.paths.filter((v): v is string => typeof v === "string" && v.trim().length > 0).map((v) => v.trim()) : [];
    if (!ref || paths.length === 0) {
      throw new ActionFailure("Give the ref of the file input (or the button that opens the file picker) and paths, a list of absolute file paths.");
    }
    for (const path of paths) {
      if (!isAbsolute(path) || !statSync(path, { throwIfNoEntry: false })?.isFile()) throw new ActionFailure(`"${path}" is not an absolute path to a file.`);
    }
    this.activity.touch(paths.length === 1 ? `Uploading ${basename(paths[0]!)}` : `Uploading ${paths.length} files`);
    const token = `u${Date.now()}${Math.floor(Math.random() * 1e6)}`;
    const marked = await this.page.inWorld(js.markFileInputScript(ref, token));
    if (!isRecord(marked)) throw new ActionFailure("The page did not answer.");
    if (typeof marked.error === "string") throw new ActionFailure(marked.error);
    try {
      const doc = await this.page.send("DOM.getDocument", { depth: 0 });
      const found = await this.page.send("DOM.querySelector", { nodeId: doc?.root?.nodeId, selector: `[data-cs-upload="${token}"]` });
      const nodeId = found?.nodeId;
      if (typeof nodeId !== "number" || nodeId === 0) {
        throw new ActionFailure("Could not reach that file input from outside the page (it may be inside a shadow root or a frame).");
      }
      this.checkGoing();
      await this.page.send("DOM.setFileInputFiles", { files: paths, nodeId });
    } catch (error) {
      if (error instanceof ActionFailure || error instanceof Stopped) throw error;
      throw new ActionFailure(`The upload did not go through: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      await this.page.inWorld(js.unmarkFileInputsScript).catch(() => undefined);
    }
    await this.settle(deadline);
    return this.ok(request, { message: `Attached ${plural(paths.length, "file")} to ${String(marked.description)}.` });
  }

  // ---- where things are

  /** Where an action lands: a ref (scrolled into view) or a point in the last screenshot's pixels. */
  private async target(p: Record<string, unknown>, o: { refuseCovered: boolean; scroll?: boolean; role?: string }): Promise<Target> {
    const ref = str(p.ref);
    if (ref) {
      const located = await this.locate(ref, o.scroll ?? true);
      if (o.refuseCovered && located.coveredBy) {
        throw new ActionFailure(
          `${located.description} is covered by ${located.coveredBy} at its centre, so a click would land on that instead. Close or scroll past what covers it, or pass force: true to click there anyway.`,
        );
      }
      return { point: located.point, description: located.description, ref };
    }
    const x = num(p.x);
    const y = num(p.y);
    if (x !== null && y !== null) {
      const point = { x: x / this.memo.scale, y: y / this.memo.scale };
      if (this.memo.viewportWidth <= 0) await this.viewportSize();
      const at = `the point (${x}, ${y})`;
      const hit = await this.page.inWorld(js.describePointScript(point.x, point.y)).catch(() => null);
      const what = isRecord(hit) && typeof hit.description === "string" ? hit.description : null;
      return { point, description: what === null ? at : isRecord(hit) && hit.frame === true ? `${at}, inside a frame from another site` : `${what} at ${at}`, ref: null };
    }
    throw new ActionFailure(`Give the ${o.role ?? "target"} either a ref from a browser_read snapshot, or x and y from a browser_read screenshot.`);
  }

  private async locate(ref: string, scroll = true): Promise<{ point: Point; description: string; coveredBy: string | null }> {
    const raw = await this.page.inWorld(js.locateScript(ref, scroll));
    if (!isRecord(raw)) throw new ActionFailure("The page did not answer.");
    if (typeof raw.error === "string") throw new ActionFailure(raw.error);
    if (typeof raw.vw === "number") this.memo.viewportWidth = raw.vw;
    return {
      point: { x: Number(raw.x), y: Number(raw.y) },
      description: typeof raw.description === "string" ? raw.description : ref,
      coveredBy: typeof raw.coveredBy === "string" ? raw.coveredBy : null,
    };
  }

  private showField(prepared: Record<string, unknown>): void {
    if (typeof prepared.vw === "number") this.memo.viewportWidth = prepared.vw;
    const rect = prepared.rect;
    if (Array.isArray(rect) && rect.length === 4 && rect.every((v) => typeof v === "number")) {
      this.activity.focusOn(rect as [number, number, number, number], this.memo.viewportWidth);
    }
  }

  /** Moves the operator's view of the agent's pointer, and gives it time to get there. */
  private async glideTo(point: Point): Promise<void> {
    const from = this.activity.cursor;
    this.activity.moveTo(point.x, point.y, this.memo.viewportWidth);
    if (!from || Math.hypot(from.x - point.x, from.y - point.y) > 2) await sleep(GLIDE_MS);
  }

  private async scrollState(): Promise<Record<string, unknown>> {
    const raw = await this.page.inWorld(js.scrollStateScript);
    return isRecord(raw) ? raw : {};
  }

  private async viewportCentre(): Promise<Point> {
    const size = await this.viewportSize();
    return { x: size.x / 2, y: size.y / 2 };
  }

  private async viewportSize(): Promise<Point> {
    const raw = await this.page.inWorld(js.viewportSizeScript);
    if (isRecord(raw) && typeof raw.w === "number" && typeof raw.h === "number") {
      this.memo.viewportWidth = raw.w;
      return { x: raw.w, y: raw.h };
    }
    return { x: 800, y: 600 };
  }

  /** Lets the page react, waits out a navigation the input started, then for the DOM to go quiet. */
  private async settle(deadline: number): Promise<void> {
    await sleep(INPUT_SETTLE_MS);
    while (this.contents.isLoading() && Date.now() < deadline) {
      this.checkGoing();
      await sleep(150);
    }
    const until = Math.min(Date.now() + QUIET_CAP_MS, deadline);
    while (Date.now() < until) {
      this.checkGoing();
      const quiet = await this.page.inWorld(js.quietScript).catch(() => null);
      if (typeof quiet !== "number" || quiet >= QUIET_FOR_MS) return;
      await sleep(100);
    }
  }

  // ---- results

  /** [result] with the dialogs the page opened during it named in the message. */
  private withDialogs(result: BrowserControlResult): BrowserControlResult {
    const seen = this.page.takeDialogs();
    if (seen.length === 0) return result;
    return { ...result, data: { ...result.data, dialogs: seen }, message: `${result.message ?? ""} ${dialogSentence(seen)}`.trim() };
  }

  private ok(
    request: BrowserControlRequest,
    o: { message?: string; url?: string; title?: string; data?: Record<string, unknown>; image?: string } = {},
  ): BrowserControlResult {
    const url = o.url ?? this.contents.getURL();
    const title = o.title ?? this.contents.getTitle();
    return {
      requestId: request.requestId,
      status: "ok",
      ...(o.message && { message: o.message }),
      ...(url && { url }),
      ...(title && { title }),
      ...(o.data && Object.keys(o.data).length > 0 && { data: o.data }),
      ...(o.image && { imagePngBase64: o.image }),
    };
  }

  private fail(request: BrowserControlRequest, message: string): BrowserControlResult {
    const url = this.contents.isDestroyed() ? "" : this.contents.getURL();
    const title = this.contents.isDestroyed() ? "" : this.contents.getTitle();
    return { requestId: request.requestId, status: "failed", message, ...(url && { url }), ...(title && { title }) };
  }

  private stoppedResult(request: BrowserControlRequest): BrowserControlResult {
    const url = this.contents.isDestroyed() ? "" : this.contents.getURL();
    const title = this.contents.isDestroyed() ? "" : this.contents.getTitle();
    return { requestId: request.requestId, status: "stopped", message: STOPPED_MESSAGE, ...(url && { url }), ...(title && { title }) };
  }
}

/** "The page showed a confirm "Sure?", answered Cancel." with the hint to accept. */
function dialogSentence(seen: DialogSeen[]): string {
  const said = seen.map((d) => {
    const quoted = `"${d.message.length > 300 ? `${d.message.slice(0, 300)}...` : d.message}"`;
    if (d.type === "confirm") return `a confirm ${quoted}, answered ${d.answer === true ? "OK" : "Cancel"}`;
    if (d.type === "prompt") return `a prompt ${quoted}, answered ${typeof d.answer === "string" ? `"${d.answer}"` : "Cancel"}`;
    return `an alert ${quoted}`;
  });
  const declined = seen.some((d) => d.type !== "alert" && d.answer !== true && typeof d.answer !== "string");
  return `The page showed ${said.join(", then ")}.${declined ? ' To answer OK instead, repeat the action with dialog: "accept".' : ""}`;
}
