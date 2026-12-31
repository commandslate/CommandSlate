// One Browser page under the DevTools Protocol: the debugger attached as the
// page is made (so its first load is in the network log), its console and
// requests in bounded buffers, an isolated world for the driver's scripts,
// and its JavaScript dialogs answered while an agent acts so it never hangs.
import type { WebContents } from "electron";

import { ConsoleBuffer, consoleLevel, consoleText, NetworkLog, resourceKind } from "./buffers.ts";

/** The isolated world the driver's scripts run in; the page cannot see into it. */
const WORLD = "commandslate-agent";

export type DialogSeen = { type: string; message: string; answer?: boolean | string | null };

export class ScriptError extends Error {}

type Params = Record<string, any>;

export class PageSession {
  readonly console = new ConsoleBuffer();
  readonly network = new NetworkLog();
  private mainFrame: string | null = null;
  private world: number | null = null;
  private dialogs = { until: 0, arming: 0, accept: false, promptText: null as string | null, log: [] as DialogSeen[] };
  private open: Promise<void> | null = null;

  constructor(readonly contents: WebContents) {
    contents.debugger.on("message", (_event, method, params) => this.onEvent(method, params as Params));
    contents.debugger.on("detach", () => {
      this.open = null;
      this.world = null;
    });
  }

  /** Attaches and turns the domains on, once; again after a detach. */
  ready(): Promise<void> {
    if (this.contents.isDestroyed()) return Promise.reject(new Error("The Browser page is gone."));
    this.open ??= (async () => {
      if (!this.contents.debugger.isAttached()) this.contents.debugger.attach("1.3");
      await Promise.all([this.raw("Page.enable"), this.raw("Runtime.enable"), this.raw("Network.enable")]);
      const tree = await this.raw("Page.getFrameTree");
      this.mainFrame = tree?.frameTree?.frame?.id ?? null;
    })().catch((error) => {
      this.open = null;
      throw error;
    });
    return this.open;
  }

  private raw(method: string, params?: Params): Promise<any> {
    return this.contents.debugger.sendCommand(method, params);
  }

  async send(method: string, params?: Params): Promise<any> {
    await this.ready();
    return this.raw(method, params);
  }

  /**
   * [box], in the page's CSS pixels, as the `clip` of a screenshot drawn at [scale]. A clip is measured
   * before the page's zoom, which follows the interface scale, where input events are in CSS pixels.
   */
  clipOf(box: { x: number; y: number; width: number; height: number }, scale: number) {
    const zoom = this.contents.getZoomFactor();
    return { x: box.x * zoom, y: box.y * zoom, width: box.width * zoom, height: box.height * zoom, scale: scale / zoom };
  }

  /** Runs [source] in the driver's isolated world; its value, or null when the page has none to give. */
  async inWorld(source: string): Promise<unknown> {
    await this.ready();
    for (let attempt = 0; attempt < 2; attempt++) {
      const context = await this.worldContext();
      try {
        const out = await this.raw("Runtime.evaluate", { expression: source, contextId: context, returnByValue: true, awaitPromise: true });
        if (out.exceptionDetails) throw new ScriptError(describeException(out.exceptionDetails));
        return out.result?.value ?? null;
      } catch (error) {
        // The document changed under the call; the next try makes the world again.
        if (error instanceof ScriptError || attempt === 1) throw error;
        this.world = null;
      }
    }
    return null;
  }

  /** Runs [expression] in the page's own world, awaiting a promise; a throw is a [ScriptError]. */
  async inPage(expression: string): Promise<unknown> {
    const out = await this.send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true, userGesture: true });
    if (out.exceptionDetails) throw new ScriptError(describeException(out.exceptionDetails));
    return out.result?.value ?? null;
  }

  private async worldContext(): Promise<number> {
    if (this.world !== null) return this.world;
    if (!this.mainFrame) {
      const tree = await this.raw("Page.getFrameTree");
      this.mainFrame = tree?.frameTree?.frame?.id ?? null;
    }
    const made = await this.raw("Page.createIsolatedWorld", { frameId: this.mainFrame, worldName: WORLD, grantUniveralAccess: false });
    this.world = made.executionContextId as number;
    return this.world;
  }

  /**
   * From now for [ms], alert, confirm and prompt answer themselves as [accept] says, and are logged.
   * Returns the arming, for [disarmDialogs] once the action is over.
   */
  armDialogs(ms: number, accept: boolean, promptText: string | null): number {
    const arming = this.dialogs.arming + 1;
    Object.assign(this.dialogs, { until: Date.now() + ms, arming, accept, promptText });
    return arming;
  }

  /** Ends [arming], unless a later action has armed again: the operator's own dialogs are theirs to answer. */
  disarmDialogs(arming: number): void {
    if (this.dialogs.arming === arming) this.dialogs.until = 0;
  }

  takeDialogs(): DialogSeen[] {
    const out = this.dialogs.log;
    this.dialogs.log = [];
    return out;
  }

  /** Closes a dialog that came up before the guard was armed; false when none was open. */
  async dismissDialog(): Promise<boolean> {
    try {
      await this.send("Page.handleJavaScriptDialog", { accept: false });
      return true;
    } catch {
      return false;
    }
  }

  private onEvent(method: string, p: Params): void {
    switch (method) {
      case "Runtime.consoleAPICalled":
        return this.console.add(consoleLevel(p.type), consoleText(p.args ?? []));
      case "Runtime.exceptionThrown":
        return this.console.add("error", describeException(p.exceptionDetails ?? {}));
      case "Runtime.executionContextDestroyed":
        if (p.executionContextId === this.world) this.world = null;
        return;
      case "Runtime.executionContextsCleared":
        this.world = null;
        return;
      case "Page.frameNavigated":
        if (!p.frame?.parentId) {
          this.mainFrame = p.frame?.id ?? this.mainFrame;
          this.world = null;
          this.console.clear();
        }
        return;
      case "Page.javascriptDialogOpening":
        return this.onDialog(p);
      case "Network.requestWillBeSent": {
        const navigation = p.type === "Document" && p.requestId === p.loaderId && (!this.mainFrame || p.frameId === this.mainFrame);
        // A new document starts a new log, as a page's Resource Timing buffer does.
        if (navigation && !p.redirectResponse) this.network.clear();
        return this.network.start(p.requestId, p.request?.url ?? "", resourceKind(p.type), (p.timestamp ?? 0) * 1000);
      }
      case "Network.responseReceived":
        return this.network.respond(p.requestId, p.response?.status ?? 0, !!(p.response?.fromDiskCache || p.response?.fromMemoryCache || p.response?.fromServiceWorker));
      case "Network.requestServedFromCache":
        return this.network.respond(p.requestId, 200, true);
      case "Network.loadingFinished":
        return this.network.finish(p.requestId, (p.timestamp ?? 0) * 1000, p.encodedDataLength ?? 0);
      case "Network.loadingFailed":
        return this.network.fail(p.requestId, (p.timestamp ?? 0) * 1000);
    }
  }

  private onDialog(p: Params): void {
    const g = this.dialogs;
    if (Date.now() >= g.until) return;
    const type = String(p.type ?? "alert");
    const message = String(p.message ?? "");
    let accept = true;
    let promptText: string | undefined;
    if (type === "confirm") {
      accept = g.accept;
      g.log.push({ type, message, answer: accept });
    } else if (type === "prompt") {
      accept = g.accept;
      const answer = accept ? (g.promptText ?? String(p.defaultPrompt ?? "")) : null;
      if (answer !== null) promptText = answer;
      g.log.push({ type, message, answer });
    } else if (type === "alert") {
      g.log.push({ type, message });
    }
    // A beforeunload asks whether to leave; leaving is what the agent asked for.
    void this.raw("Page.handleJavaScriptDialog", { accept, ...(promptText !== undefined && { promptText }) }).catch(() => undefined);
  }
}

function describeException(d: Params): string {
  return String(d.exception?.description ?? d.exception?.value ?? d.text ?? "Uncaught");
}
