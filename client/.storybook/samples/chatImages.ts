// Pictures sent with a chat message, for the gallery, lightbox, file chip
// and composer stories: sample screenshots drawn as SVG, and an engine that
// answers readChatImage for them (img1) the way the real one does, with the
// picture or with why it cannot be shown.
import type { Picture } from "../../src/renderer/chat/_lib/imageProblems.ts";
import type { AskHandler, StoreSeed } from "../mocks/index.ts";

/** A sample screenshot: a window in [hue] with a bar, a card and lines, [w] x [h]. */
function screenshot(hue: number, w: number, h: number): string {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">
<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="hsl(${hue} 60% 62%)"/><stop offset="1" stop-color="hsl(${hue + 40} 55% 38%)"/></linearGradient></defs>
<rect width="${w}" height="${h}" fill="url(#g)"/>
<rect x="${w * 0.08}" y="${h * 0.1}" width="${w * 0.84}" height="${h * 0.8}" rx="${h * 0.04}" fill="#fff" fill-opacity="0.92"/>
<rect x="${w * 0.08}" y="${h * 0.1}" width="${w * 0.84}" height="${h * 0.11}" rx="${h * 0.04}" fill="hsl(${hue} 30% 22%)"/>
<rect x="${w * 0.14}" y="${h * 0.32}" width="${w * 0.34}" height="${h * 0.46}" rx="${h * 0.03}" fill="hsl(${hue} 70% 90%)"/>
${[0, 1, 2, 3].map((i) => `<rect x="${w * 0.54}" y="${h * (0.34 + i * 0.11)}" width="${w * (0.32 - i * 0.05)}" height="${h * 0.04}" rx="${h * 0.02}" fill="hsl(${hue} 15% 70%)"/>`).join("")}
</svg>`;
  return btoa(svg);
}

export const SAMPLE_DIR = "/Users/sample/.commandslate/workspaces/acme/dropped";

/** Sample pictures by path, each with its own colour and shape. */
const SHOTS: Record<string, { hue: number; w: number; h: number }> = {};

/** A picture that draws, as the engine names it. */
export function samplePicture(name: string, hue = 210, w = 1440, h = 900): Picture {
  const path = `${SAMPLE_DIR}/${name}`;
  SHOTS[path] = { hue, w, h };
  return { path, name, mime: "image/png", width: w, height: h };
}

/** A picture the engine's probe already said it cannot show. */
export const brokenPicture = (name: string, problem: NonNullable<Picture["problem"]>, more: Partial<Picture> = {}): Picture => ({
  path: `${SAMPLE_DIR}/${name}`,
  name,
  problem,
  ...more,
});

/** Several sample screenshots, in a spread of colours and shapes. */
export const samplePictures = (n: number): Picture[] =>
  Array.from({ length: n }, (_, i) => samplePicture(`capture-${i + 1}.png`, (i * 47) % 360, i % 3 === 1 ? 900 : 1440, i % 3 === 1 ? 1400 : 900));

/** readChatImage for the samples; a path it was not given answers missing, as a file gone from disk does. */
export const readSamplePicture: AskHandler<"readChatImage"> = (body) => {
  const shot = SHOTS[body.path];
  if (!shot) return { type: "chatImage", path: body.path, problem: "missing" };
  return { type: "chatImage", path: body.path, mime: "image/svg+xml", data: screenshot(shot.hue, shot.w, shot.h), width: shot.w, height: shot.h };
};

/** A read that never answers: the tile or the lightbox stays as it is while it waits. */
export const readNever: AskHandler<"readChatImage"> = () => undefined;

/** A read the engine answers with [problem], as for a file that changed after its probe. */
export const readFailing =
  (problem: NonNullable<Picture["problem"]>, more: { bytes?: number; detail?: string } = {}): AskHandler<"readChatImage"> =>
  (body) =>
    ({ type: "chatImage", path: body.path, problem, ...more });

/** The store the reads need: a workspace and a thread to read them for. */
export const pictureStore: StoreSeed = { workspaceDir: "/Users/sample/.commandslate/workspaces/acme", threadId: "t-sample" };
