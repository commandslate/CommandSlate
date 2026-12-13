// A thread chat's pictures, read through the engine (readChatImage, img1):
// the renderer never opens the file itself. The engine probes each one and scales it to the box asked for, so a
// thumbnail decodes only what covers its tile and the lightbox only what
// fits the window. What is wrong with a picture comes back as its problem,
// worded by `imageProblems.ts`.
import { useEffect, useState } from "react";

import { ask, getState } from "../../store.ts";
import type { ImageProblem, Picture } from "./imageProblems.ts";

export * from "./imageProblems.ts";

/** What a read gave: the picture to draw, or why there is none. */
export type Loaded = { url: string } | { problem: ImageProblem; bytes?: number; detail?: string };

type Fit = "cover" | "contain";

/** Thumbnails read once a session, by path and box; the oldest go when there are many. */
const kept = new Map<string, Promise<Loaded>>();
const KEEP = 240;

// A data: URL, which the page's policy lets an image load (blob: it does not).
const toUrl = (data: string, mime: string) => `data:${mime};base64,${data}`;

async function readImage(path: string, width: number, height: number, fit: Fit): Promise<Loaded> {
  const { workspaceDir, threadId } = getState();
  if (!workspaceDir) return { problem: "unreadable" };
  try {
    const reply = await ask({ type: "readChatImage", workspaceDir, threadId: threadId ?? undefined, path, width, height, fit }, "chatImage");
    if (reply.data && reply.mime) return { url: toUrl(reply.data, reply.mime) };
    return { problem: reply.problem ?? "unreadable", bytes: reply.bytes, detail: reply.detail };
  } catch (e) {
    return { problem: "unreadable", detail: e instanceof Error ? e.message : undefined };
  }
}

/** A box of CSS pixels in the device's own. */
const devicePx = (n: number) => Math.round(n * (window.devicePixelRatio || 1));

/** A thumbnail covering a box of [width] x [height] CSS pixels, kept for the session. */
function readThumbnail(path: string, width: number, height: number): Promise<Loaded> {
  const [w, h] = [devicePx(width), devicePx(height)];
  const key = `${path}\n${w}x${h}`;
  const have = kept.get(key);
  if (have) {
    // Newest last, so the oldest is first to go.
    kept.delete(key);
    kept.set(key, have);
    return have;
  }
  const read = readImage(path, w, h, "cover");
  // A failure is not kept: the file may be back next time.
  void read.then((r) => "problem" in r && kept.get(key) === read && kept.delete(key));
  kept.set(key, read);
  while (kept.size > KEEP) kept.delete(kept.keys().next().value!);
  return read;
}

/** The picture as the lightbox shows it, fitting a window of [width] x [height] CSS pixels. Not kept: it goes with the lightbox. */
const readFull = (path: string, width: number, height: number) => readImage(path, devicePx(width), devicePx(height), "contain");

type PictureState = { state: "loading" } | ({ state: "ready" } & Loaded);

const known = (p: Picture): PictureState | null =>
  p.problem ? { state: "ready", problem: p.problem, bytes: p.bytes, detail: p.detail } : null;

/**
 * A thumbnail's read, for a component: loading, then the picture or its
 * problem. A picture whose probe already failed is not read again.
 */
export function useThumbnail(picture: Picture, width: number, height: number): PictureState {
  const [state, setState] = useState<PictureState>(() => known(picture) ?? { state: "loading" });
  useEffect(() => {
    const failed = known(picture);
    if (failed) return setState(failed);
    let live = true;
    setState({ state: "loading" });
    void readThumbnail(picture.path, width, height).then((r) => live && setState({ state: "ready", ...r }));
    return () => {
      live = false;
    };
    // The picture by what it is, not by the object a re-render makes.
  }, [picture.path, picture.problem, width, height]);
  return state;
}

/** The lightbox's read of one picture, let go when it is put away. The window's size at opening is its budget. */
export function useFullPicture(picture: Picture): PictureState {
  const [state, setState] = useState<PictureState>(() => known(picture) ?? { state: "loading" });
  useEffect(() => {
    const failed = known(picture);
    if (failed) return setState(failed);
    let live = true;
    setState({ state: "loading" });
    void readFull(picture.path, window.innerWidth, window.innerHeight).then((r) => live && setState({ state: "ready", ...r }));
    return () => {
      live = false;
    };
  }, [picture.path, picture.problem]);
  return state;
}
