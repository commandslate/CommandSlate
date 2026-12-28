// The door between a window and the driver. The window says which Browser page
// an agent's request is for (or why it has none); the driver acts on it here,
// in the main process, and the answer goes straight to the engine. Nothing of
// this is reachable from the page: it has no preload, and the driver's scripts
// run in a world of their own.
import { readFile, stat } from "node:fs/promises";

import { app, clipboard, ClipboardItem, dialog, session, webContents, type WebContents } from "electron";

import { CHANNEL, type BridgeEvent, type BrowserCookieImport, type FilePick } from "../../shared/bridge.ts";
import { handle, on, windowOf } from "../handlers.ts";
import { IDLE_ACTIVITY, type BrowserControlJob, type BrowserControlResult, type BrowserControlResultRequest, type BrowserPick } from "../../shared/browserControl.ts";
import { AgentActivity } from "./activity.ts";
import { ACTIONS, Driver, EMPTY_MESSAGE, STOPPED_MESSAGE } from "./driver.ts";
import { readCookieFile } from "./cookieFile.ts";
import { PageSession } from "./page.ts";
import { pickOn } from "./pick.ts";
import { endPickScript } from "./scripts.ts";
import { answerSizes } from "./sizes.ts";

/** The Browser's cookie jar; only its pages are driven. */
const BROWSER_PARTITION = "persist:browser";
/** A cookie export is text of a few hundred KB at most. */
const COOKIE_FILE_LIMIT = 8 * 1024 * 1024;

const sessions = new Map<number, PageSession>();
const activities = new Map<number, AgentActivity>();

/** Each Browser page's debugger goes on as the page is made, so its first load is logged. */
function watchBrowserPages(): void {
  const watch = (contents: WebContents) => {
    if (!isBrowserPage(contents) || sessions.has(contents.id)) return;
    const page = new PageSession(contents);
    sessions.set(contents.id, page);
    void page.ready().catch(() => undefined);
    contents.once("destroyed", () => sessions.delete(contents.id));
  };
  app.on("web-contents-created", (_, contents) => {
    // A guest has its partition as it is made, before its first request.
    watch(contents);
    contents.on("did-attach-webview", (_event, guest) => watch(guest));
  });
}

function isBrowserPage(contents: WebContents): boolean {
  return contents.getType() === "webview" && contents.session === session.fromPartition(BROWSER_PARTITION);
}

function activityFor(host: WebContents): AgentActivity {
  let activity = activities.get(host.id);
  if (!activity) {
    activity = new AgentActivity((state) => {
      if (!host.isDestroyed()) host.send(CHANNEL.event, { type: "browserActivity", activity: state } satisfies BridgeEvent);
    });
    activities.set(host.id, activity);
    host.once("destroyed", () => activities.delete(host.id));
  }
  return activity;
}

/** Browser page [id], only when it is in the asking window: never the window itself, nor another window's page. */
function browserPageIn(id: number, host: WebContents): WebContents | null {
  const contents = webContents.fromId(id);
  return contents && !contents.isDestroyed() && isBrowserPage(contents) && contents.hostWebContents?.id === host.id ? contents : null;
}

function pageFor(id: number, host: WebContents): PageSession | null {
  const contents = browserPageIn(id, host);
  if (!contents) return null;
  let page = sessions.get(id);
  if (!page) {
    page = new PageSession(contents);
    sessions.set(id, page);
    contents.once("destroyed", () => sessions.delete(id));
  }
  return page;
}

/** The answer for a job, run on its page when it has one. */
async function answerJob(job: BrowserControlJob, host: WebContents): Promise<BrowserControlResult> {
  const { request } = job;
  const activity = activityFor(host);
  if (activity.stopped) return { requestId: request.requestId, status: "stopped", message: STOPPED_MESSAGE };
  if (!ACTIONS.has(request.action)) return { requestId: request.requestId, status: "failed", message: `Unknown browser action "${request.action}".` };
  if (job.unavailable) return { requestId: request.requestId, status: "unavailable", message: job.unavailable };
  if (job.refused) return { requestId: request.requestId, status: "failed", message: job.refused };
  // The Sizes canvas is several pages, not the one the other actions drive.
  if (request.action === "sizes") return answerSizes(job, activity, (id) => pageFor(id, host));
  const page =job.webContentsId === null ? null : pageFor(job.webContentsId, host);
  if (!page) {
    if (job.empty && request.action === "tabs") {
      const tabs = job.tabs ?? [{ id: "tab-1", active: true, url: null }];
      return { requestId: request.requestId, status: "ok", ...(job.tabNote && { message: job.tabNote }), data: { tabs } };
    }
    if (job.empty) {
      const message = request.action === "viewport" ? "The browser tab is empty. Open a page first with browser_act navigate, then set its viewport." : EMPTY_MESSAGE;
      return { requestId: request.requestId, status: "failed", message };
    }
    return { requestId: request.requestId, status: "unavailable", message: "The browser panel has no live tab yet - it may still be opening. Try again in a moment." };
  }
  try {
    await page.ready();
  } catch (error) {
    return { requestId: request.requestId, status: "unavailable", message: `The Browser's page could not be driven: ${error instanceof Error ? error.message : String(error)}` };
  }
  const result = await new Driver(page, activity, job).run(request);
  return withFrame(result, job.frame);
}

/** [result], naming the Sizes frame it was run in ([frame]), when the canvas is up. */
export function withFrame(result: BrowserControlResult, frame: BrowserControlJob["frame"]): BrowserControlResult {
  if (!frame) return result;
  return { ...result, data: { ...result.data, frame: frame.id, frameSize: frame.size } };
}

/**
 * Serves the window's side: a request to run, and the operator's Stop and
 * Let it continue. [answer] hands a result to the engine.
 */
export function serveBrowserDriver(answer: (body: BrowserControlResultRequest, environmentId?: string) => Promise<void>): void {
  watchBrowserPages();
  // Only an app window has a Browser panel. A browser tab never answers an
  // agent's request (the gateway refuses it before it gets here, and this
  // says no again), so a tab can never change which window drives the Browser.
  handle(CHANNEL.browserControl, async (caller, job: BrowserControlJob) => {
    if (caller.kind !== "window") throw new Error("only an app window drives the Browser");
    let result: BrowserControlResult;
    try {
      result = await answerJob(job, caller.sender);
    } catch (error) {
      result = { requestId: job.request.requestId, status: "failed", message: `The browser action failed: ${error instanceof Error ? error.message : String(error)}` };
    }
    await answer({ type: "browserControlResult", workspaceDir: job.workspaceDir, threadId: job.threadId, result }, job.environmentId);
    return result;
  });
  on(CHANNEL.browserAgentStop, (caller, stopped: boolean) => {
    if (caller.kind !== "window") return;
    const activity = activityFor(caller.sender);
    if (stopped) activity.stop();
    else activity.resume();
  });
  on(CHANNEL.browserViewportFit, (caller, id: number) => {
    if (caller.kind !== "window") return;
    const page = pageFor(id, caller.sender);
    if (!page) return;
    void page.send("Emulation.clearDeviceMetricsOverride").catch(() => undefined);
    activityFor(caller.sender).setViewport(null);
  });
  handle(CHANNEL.browserActivity, (caller) => (caller.kind === "window" ? activityFor(caller.sender).snapshot() : IDLE_ACTIVITY));
  // The visible part of the page, as an image on the clipboard.
  handle(CHANNEL.browserCopyScreenshot, async (caller, id: number) => {
    const contents = caller.kind === "window" ? browserPageIn(id, caller.sender) : null;
    if (!contents) return false;
    const image = await contents.capturePage();
    if (image.isEmpty()) return false;
    const png = image.toPNG();
    await clipboard.write([new ClipboardItem({ "image/png": new Blob([new Uint8Array(png)], { type: "image/png" }) })]);
    return true;
  });
  handle(CHANNEL.browserPick, async (caller, id: number): Promise<BrowserPick | null> => {
    const page = caller.kind === "window" ? pageFor(id, caller.sender) : null;
    return page ? pickOn(page) : null;
  });
  on(CHANNEL.browserPickEnd, (caller, id: number) => {
    const page = caller.kind === "window" ? pageFor(id, caller.sender) : null;
    void page?.inWorld(endPickScript).catch(() => undefined);
  });
  // Every Browser page shares the one jar, so this clears it for all of them.
  handle(CHANNEL.browserClearData, async (_event, what: "cookies" | "cache") => {
    const jar = session.fromPartition(BROWSER_PARTITION);
    if (what === "cache") await jar.clearCache();
    else await jar.clearStorageData({ storages: ["cookies", "localstorage", "indexdb", "serviceworkers", "cachestorage", "filesystem", "shadercache"] });
  });
  // The operator's own sign-ins, from a file they exported and pick here: the page names no path,
  // and only an app window may ask. Null when they picked nothing.
  handle(CHANNEL.browserImportCookies, async (caller, pick: FilePick): Promise<BrowserCookieImport | null> => {
    const owner = windowOf(caller);
    if (!owner) return null;
    // A scripted check answers for the dialog, which nothing but a person can.
    const scripted = process.env.CS_DESKTOP_PICK_FILES;
    const picked = scripted
      ? { canceled: false, filePaths: [scripted] }
      : await dialog.showOpenDialog(owner, {
          title: pick.message,
          message: pick.message,
          buttonLabel: pick.prompt,
          properties: ["openFile"],
          filters: [
            { name: "Cookies", extensions: ["txt", "json"] },
            { name: "*", extensions: ["*"] },
          ],
        });
    const file = picked.filePaths[0];
    if (picked.canceled || !file) return null;
    if ((await stat(file)).size > COOKIE_FILE_LIMIT) throw new Error("the cookie file is too large");
    const { cookies, skipped } = readCookieFile(await readFile(file, "utf8"));
    const jar = session.fromPartition(BROWSER_PARTITION).cookies;
    // One the jar refuses (a bad prefix, an odd host) is counted, not fatal.
    const taken = await Promise.all(
      cookies.map((cookie) =>
        jar.set(cookie).then(
          () => true,
          () => false,
        ),
      ),
    );
    const imported = taken.filter(Boolean).length;
    await jar.flushStore();
    return { imported, skipped: skipped + cookies.length - imported };
  });
}
