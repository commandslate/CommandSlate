// An agent's `browser_sizes`: the window has opened the Browser's Sizes
// canvas, one real page per size, each laid out at its true CSS size. This
// waits for each page to load and takes one screenshot of each, labelled with
// its size. A page that did not load is named, and the rest still answer.
import { nativeImage } from "electron";

import type { BrowserControlJob, BrowserControlResult, SizesFrameJob } from "../../shared/browserControl.ts";
import type { AgentActivity } from "./activity.ts";
import { STOPPED_MESSAGE } from "./driver.ts";
import type { PageSession } from "./page.ts";

/** The widest a size's screenshot is, in pixels: a CSS pixel each up to here, as `browser_read` screenshot. */
const SHOT_MAX_WIDTH = 1280;
/** After a page stops loading, how long it gets to draw (fonts, a first animation frame) before the shot. */
const SETTLE_MS = 400;

const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, Math.max(0, ms)));

/** One size's answer: its screenshot (base64 PNG), or why there is none. */
type SizeShot = { frame: string; size: string; width: number; height: number; status: "ok" | "failed"; url?: string; message?: string; image?: string };

/** Waits for [page] to finish loading, by [deadline]; the load's failure, if it failed. */
async function loaded(page: PageSession, deadline: number, known?: string): Promise<string | null> {
  const contents = page.contents;
  let failure: string | null = known ?? null;
  const failed = (_: unknown, code: number, description: string, _url: string, mainFrame: boolean) => {
    if (mainFrame && code !== -3) failure = description || `error ${code}`;
  };
  contents.on("did-fail-load", failed);
  try {
    while ((contents.isLoading() || !contents.getURL()) && Date.now() < deadline && !contents.isDestroyed()) await sleep(100);
    if (contents.isDestroyed()) return "the frame was closed.";
    if (contents.isLoading()) return failure ?? "it was still loading when the wait ran out.";
    return failure;
  } finally {
    if (!contents.isDestroyed()) contents.off("did-fail-load", failed);
  }
}

/**
 * The page's visible part at its own size, shrunk to CSS pixels (at most [SHOT_MAX_WIDTH] wide).
 * The canvas draws each frame scaled down, so its composited surface is small and a plain capture
 * comes back blurred; a clip of the CSS viewport with `captureBeyondViewport` has Chromium draw
 * the page afresh at full size for the shot.
 */
async function shoot(page: PageSession, cssWidth: number, cssHeight: number): Promise<string> {
  const scroll = (await page.send("Runtime.evaluate", { expression: "[scrollX, scrollY]", returnByValue: true }))?.result?.value;
  const [x, y] = Array.isArray(scroll) ? scroll.map(Number) : [0, 0];
  const clip = page.clipOf({ x: x || 0, y: y || 0, width: cssWidth, height: cssHeight }, 1);
  const shot = await page.send("Page.captureScreenshot", { format: "png", captureBeyondViewport: true, clip });
  if (typeof shot?.data !== "string") throw new Error("this frame cannot take a screenshot.");
  let image = nativeImage.createFromBuffer(Buffer.from(shot.data, "base64"));
  const want = Math.max(1, Math.round(Math.min(cssWidth, SHOT_MAX_WIDTH)));
  if (image.getSize().width > want) image = image.resize({ width: want, quality: "good" });
  return image.toPNG().toString("base64");
}

async function shotOf(frame: SizesFrameJob, pageOf: (id: number) => PageSession | null, deadline: number): Promise<SizeShot> {
  const base = { frame: frame.frame, size: frame.size, width: frame.width, height: frame.height };
  const page = frame.webContentsId === null ? null : pageOf(frame.webContentsId);
  if (!page) return { ...base, status: "failed", message: frame.failure ? `Did not load: ${frame.failure}` : "Its page never came up in the Browser." };
  try {
    await page.ready();
    const failure = await loaded(page, deadline, frame.failure);
    const url = page.contents.getURL() || undefined;
    if (failure) return { ...base, status: "failed", url, message: `Did not load: ${failure}` };
    await sleep(SETTLE_MS);
    return { ...base, status: "ok", url, image: await shoot(page, frame.width, frame.height) };
  } catch (error) {
    return { ...base, status: "failed", message: `No screenshot: ${error instanceof Error ? error.message : String(error)}` };
  }
}

/** The answer to a `sizes` job: one labelled screenshot per size, in the order asked. */
export async function answerSizes(job: BrowserControlJob, activity: AgentActivity, pageOf: (id: number) => PageSession | null): Promise<BrowserControlResult> {
  const { request } = job;
  const sizes = job.sizes;
  if (!sizes || sizes.frames.length === 0) return { requestId: request.requestId, status: "failed", message: "The Browser did not open the Sizes canvas." };
  const deadline = Date.now() + request.timeoutSeconds * 1000;
  activity.touch(`Laying the page out at ${sizes.frames.length} sizes`);
  // Every frame loads at once; the shots are taken one by one, in the order asked.
  const waits = sizes.frames.map((frame) => shotOf(frame, pageOf, deadline));
  const shots: SizeShot[] = [];
  for (const wait of waits) shots.push(await wait);
  if (activity.stopped) return { requestId: request.requestId, status: "stopped", message: STOPPED_MESSAGE };
  const failed = shots.filter((s) => s.status === "failed");
  const names = shots.map((s) => `${s.size} (${s.width}x${s.height}, ${s.frame})`).join(", ");
  const message =
    failed.length === 0
      ? `${sizes.url} at ${shots.length} size${shots.length === 1 ? "" : "s"}: ${names}. One screenshot per size follows, each labelled; the Sizes canvas stays open on the operator's screen. browser_read, browser_act and browser_eval work on ${shots[0].frame} (${shots[0].size}) unless given frame (a frame id or size).`
      : `${failed.length} of ${shots.length} size${shots.length === 1 ? "" : "s"} did not give a screenshot: ${failed.map((s) => `${s.size} - ${s.message}`).join("; ")}.${failed.length < shots.length ? " The others follow, each labelled." : ""}`;
  return {
    requestId: request.requestId,
    status: failed.length === 0 ? "ok" : "failed",
    message,
    url: sizes.url,
    data: { sizes: shots },
  };
}
