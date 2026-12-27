// The operator pointing at the page: what they picked, with a picture of it.
import { nativeImage } from "electron";

import type { BrowserPick } from "../../shared/browserControl.ts";
import type { PageSession } from "./page.ts";
import { pickScript } from "./scripts.ts";

/** How much of the page around the pick its picture shows, in CSS pixels. */
const AROUND = 24;

/** The widest a picture is, in pixels. */
const MAX_WIDTH = 1280;

/** How long a pick waits for its picture. */
const PICTURE_MS = 3_000;

/** Waits for the operator to pick on [page]; null when they gave up, or the page went away under them. */
export async function pickOn(page: PageSession): Promise<BrowserPick | null> {
  const picked = (await page.inWorld(pickScript).catch(() => null)) as Omit<BrowserPick, "picture"> | null;
  if (!picked) return null;
  // The pick still stands without its picture: a page that draws no frame (hidden, or stuck) never gives one.
  const late = new Promise<null>((done) => setTimeout(done, PICTURE_MS, null));
  return { ...picked, picture: await Promise.race([pictureOf(page, picked).catch(() => null), late]) };
}

async function pictureOf(page: PageSession, { box, viewport }: Omit<BrowserPick, "picture">): Promise<Uint8Array | null> {
  // The visible page whole, cropped here: Chromium's own `clip` draws the wrong part of a scrolled page.
  const shot = await page.send("Page.captureScreenshot", { format: "png", captureBeyondViewport: false });
  if (typeof shot?.data !== "string") return null;
  const whole = nativeImage.createFromBuffer(Buffer.from(shot.data, "base64"));
  if (whole.isEmpty()) return null;
  const size = whole.getSize();
  const scale = size.width / viewport.width;
  const left = Math.max(0, Math.floor((box.x - AROUND) * scale));
  const top = Math.max(0, Math.floor((box.y - AROUND) * scale));
  const width = Math.min(size.width, Math.ceil((box.x + box.width + AROUND) * scale)) - left;
  const height = Math.min(size.height, Math.ceil((box.y + box.height + AROUND) * scale)) - top;
  if (width < 1 || height < 1) return null;
  const image = whole.crop({ x: left, y: top, width, height });
  return new Uint8Array((width > MAX_WIDTH ? image.resize({ width: MAX_WIDTH, quality: "good" }) : image).toPNG());
}
