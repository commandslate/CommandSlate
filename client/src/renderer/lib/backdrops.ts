// What is drawn behind the app. A look is any mix of a colour, CSS
// background layers, an image, a video and an HTML page run in a sandbox,
// so a still, a gradient, an ASCII scene or a canvas animation are one kind
// of thing. A saved backdrop is a named look an installed plugin brings (each
// one the operator or an agent saves is a plugin of its own, engine
// `look_plugins.rs`); a theme may carry one of its own. The operator's
// choice wins: a saved id, "off", or nothing to follow the theme.
//
// The engine checks every file before it is saved; this reads leniently and
// drops what it cannot use, so a hand-edited file shows what it can.

/** The choice that shows nothing, the theme's own look included. */
export const BACKDROP_OFF = "off";

export type Fit = "cover" | "contain" | "fill" | "tile" | "center";

/** A medium's source, already a URL the page may load: https, data:, or the backdrops folder through `cs-file://backdrop/`. */
export type Media = { src: string; opacity: number; blur: number };

export type Look = {
  color: string | null;
  css: string | null;
  image: (Media & { fit: Fit; position: string }) | null;
  video: (Media & { rate: number }) | null;
  /** The page's address: always a file served from the backdrops folder. */
  html: string | null;
  /** How solid the panels are over it, 0 to 1. */
  glass: number;
  /** The blur under the panels, in px. */
  frost: number;
  /** Whether it reads dark, when it says. */
  dark: boolean | null;
};

export type SavedBackdrop = { id: string; name: string; description: string; look: Look | null };

/** The default glass: solid enough that the chat reads over the brightest look. */
export const DEFAULT_GLASS = 0.82;
export const DEFAULT_FROST = 14;

const FITS: readonly Fit[] = ["cover", "contain", "fill", "tile", "center"];
const FILE = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,99}$/;

const PLUGIN_ID = /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/;

/** How a `cs-file:` address is loaded on this page: as it is in the app, the gateway's http address in a browser tab. */
let localAddress = (address: string): string => address;

/** Set once, before the first look is read, by a browser tab's bridge setup. */
export function setLocalAddress(resolve: (address: string) => string): void {
  localAddress = resolve;
}

/** A file in the backdrops folder of the installed plugin [plugin] that brings the look, as the main process serves it. */
export const backdropFileUrl = (file: string, plugin?: string): string =>
  localAddress(plugin && PLUGIN_ID.test(plugin) ? `cs-file://backdrop/${plugin}/${file}` : `cs-file://backdrop/${file}`);

const obj = (v: unknown): Record<string, unknown> | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
const num = (v: unknown, lo: number, hi: number, fallback: number) => (typeof v === "number" && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : fallback);

function sourceOf(media: Record<string, unknown>, dataUrl: boolean, plugin: string | undefined): string | null {
  const { url, file } = media;
  if (typeof url === "string" && (url.startsWith("https://") || (dataUrl && url.startsWith("data:image/")))) return url;
  if (typeof file === "string" && FILE.test(file)) return backdropFileUrl(file, plugin);
  return null;
}

/** A look from its JSON (a backdrop file, or a theme's `backdrop`), its files in installed plugin [plugin]'s folder; null when it shows nothing. */
export function parseLook(json: unknown, plugin?: string): Look | null {
  const j = obj(json);
  if (!j) return null;
  const color = typeof j.color === "string" && /^#?([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(j.color.trim()) ? hexToCss(j.color.trim()) : null;
  const css = typeof j.css === "string" && j.css.trim() !== "" ? j.css : null;
  const rawImage = obj(j.image);
  const imageSrc = rawImage ? sourceOf(rawImage, true, plugin) : null;
  const image =
    rawImage && imageSrc
      ? {
          src: imageSrc,
          fit: FITS.find((f) => f === rawImage.fit) ?? "cover",
          position: typeof rawImage.position === "string" && rawImage.position.length <= 40 ? rawImage.position : "center",
          opacity: num(rawImage.opacity, 0, 1, 1),
          blur: num(rawImage.blur, 0, 60, 0),
        }
      : null;
  const rawVideo = obj(j.video);
  const videoSrc = rawVideo ? sourceOf(rawVideo, false, plugin) : null;
  const video = rawVideo && videoSrc ? { src: videoSrc, opacity: num(rawVideo.opacity, 0, 1, 1), blur: num(rawVideo.blur, 0, 60, 0), rate: num(rawVideo.rate, 0.25, 4, 1) } : null;
  const page = obj(j.html);
  const html = page && typeof page.file === "string" && FILE.test(page.file) ? backdropFileUrl(page.file, plugin) : null;
  if (!color && !css && !image && !video && !html) return null;
  return {
    color,
    css,
    image,
    video,
    html,
    glass: num(j.glass, 0, 1, DEFAULT_GLASS),
    frost: num(j.frost, 0, 40, DEFAULT_FROST),
    dark: typeof j.dark === "boolean" ? j.dark : null,
  };
}

/** `#rgb`, `#rrggbb` or the theme files' `#aarrggbb` as CSS. */
function hexToCss(raw: string): string {
  let hex = raw.replace(/^#/, "");
  if (hex.length === 3) hex = [...hex].map((c) => c + c).join("");
  if (hex.length === 6) return `#${hex}`;
  const a = parseInt(hex.slice(0, 2), 16) / 255;
  return `rgba(${parseInt(hex.slice(2, 4), 16)}, ${parseInt(hex.slice(4, 6), 16)}, ${parseInt(hex.slice(6, 8), 16)}, ${a.toFixed(3)})`;
}

/** The saved backdrops as the engine lists them, each with the installed plugin it came with; a file whose look shows nothing keeps its tile, marked broken. */
export function savedBackdrops(json: readonly unknown[]): SavedBackdrop[] {
  return json.flatMap((raw) => {
    const j = obj(raw);
    if (!j || typeof j.id !== "string") return [];
    const name = typeof j.name === "string" && j.name.trim() ? j.name.trim() : j.id;
    const plugin = typeof j.plugin === "string" ? j.plugin : undefined;
    return [{ id: j.id, name, description: typeof j.description === "string" ? j.description : "", look: parseLook(j, plugin) }];
  });
}

/** A look made of CSS alone, as the scene themes' are. */
const cssLook = (css: string, dark: boolean, glass: number): Look => ({ color: null, css, image: null, video: null, html: null, glass, frost: DEFAULT_FROST, dark });

/** Scattered stars as three tiled layers, so the field does not visibly repeat. */
const STARS = [
  "radial-gradient(1px 1px at 23px 41px, rgba(255, 255, 255, 0.85), transparent) 0 0 / 173px 167px",
  "radial-gradient(1px 1px at 97px 13px, rgba(220, 230, 255, 0.6), transparent) 0 0 / 241px 229px",
  "radial-gradient(1.5px 1.5px at 151px 83px, rgba(255, 244, 220, 0.75), transparent) 0 0 / 311px 293px",
  "radial-gradient(1px 1px at 61px 131px, rgba(255, 255, 255, 0.5), transparent) 0 0 / 137px 149px",
].join(", ");

/** Bubbles drifting in deep water, two tiled layers. */
const BUBBLES = [
  "radial-gradient(2px 2px at 30px 60px, rgba(190, 235, 255, 0.35), transparent) 0 0 / 211px 263px",
  "radial-gradient(1.5px 1.5px at 120px 20px, rgba(190, 235, 255, 0.25), transparent) 0 0 / 157px 181px",
].join(", ");

/** A record's grooves, as thin rings round a point off the window's corner. */
const GROOVES = (at: string) =>
  `radial-gradient(circle at ${at}, transparent 0 17%, rgba(255, 220, 170, 0.06) 17.3%, transparent 17.8%, transparent 23%, rgba(255, 220, 170, 0.05) 23.3%, transparent 23.8%, transparent 29%, rgba(255, 220, 170, 0.05) 29.3%, transparent 29.8%, transparent 35%, rgba(255, 220, 170, 0.06) 35.3%, transparent 35.8%)`;

/** The scene themes' own looks: each a small painting in CSS layers (top first), drawn from the scene it was first cut for. */
export const SCENE_LOOKS: Readonly<Record<string, Look>> = {
  // Sun shafts from the surface, drifting bubbles and a glow off the sand.
  "scene-aquarium": cssLook(
    [
      BUBBLES,
      "radial-gradient(ellipse 70% 40% at 30% -10%, rgba(80, 190, 255, 0.32), transparent 70%)",
      "radial-gradient(ellipse 50% 30% at 80% -5%, rgba(60, 160, 240, 0.2), transparent 70%)",
      "radial-gradient(ellipse 80% 28% at 50% 108%, rgba(216, 192, 138, 0.18), transparent 70%)",
      "linear-gradient(180deg, transparent 30%, rgba(4, 20, 36, 0.8) 100%)",
      "repeating-linear-gradient(104deg, rgba(140, 215, 255, 0) 0px, rgba(140, 215, 255, 0.06) 50px, rgba(140, 215, 255, 0) 120px, rgba(140, 215, 255, 0) 230px)",
      "linear-gradient(180deg, #04182c 0%, #072a45 45%, #0b3a5a 100%)",
    ].join(", "),
    true,
    0.78,
  ),
  // Stars over nebula clouds, a faint milky band across, and the accent's glow at the heart.
  "scene-starfield": cssLook(
    [
      STARS,
      "radial-gradient(ellipse 45% 30% at 28% 32%, rgba(120, 90, 220, 0.22), transparent 70%)",
      "radial-gradient(ellipse 40% 28% at 74% 64%, rgba(40, 140, 220, 0.18), transparent 70%)",
      "radial-gradient(ellipse 28% 18% at 56% 44%, rgba(230, 120, 200, 0.12), transparent 70%)",
      "linear-gradient(155deg, transparent 32%, rgba(200, 210, 255, 0.05) 47%, rgba(255, 240, 230, 0.07) 52%, transparent 68%)",
      "radial-gradient(circle at 50% 50%, color-mix(in srgb, var(--cs-accent) 10%, transparent), transparent 40%)",
      "linear-gradient(180deg, #03040d 0%, #070a1c 50%, #030410 100%)",
    ].join(", "),
    true,
    0.78,
  ),
  // A warm lamp in the corner, and a record turning low on the left: its label and grooves.
  "scene-vinyl": cssLook(
    [
      "radial-gradient(circle at 80% 10%, rgba(255, 226, 176, 0.55), transparent 9%)",
      "radial-gradient(circle at 80% 12%, rgba(255, 184, 96, 0.2), transparent 45%)",
      GROOVES("16% 112%"),
      "radial-gradient(circle at 16% 112%, rgba(255, 150, 70, 0.3) 0 6%, rgba(255, 150, 70, 0) 6.4%)",
      "radial-gradient(circle at 16% 112%, rgba(0, 0, 0, 0.55) 0%, rgba(0, 0, 0, 0.35) 36%, transparent 37%)",
      "radial-gradient(ellipse at 72% 90%, rgba(255, 168, 80, 0.14), transparent 55%)",
      "linear-gradient(180deg, #0d0a07 0%, #17110b 50%, #21170e 100%)",
    ].join(", "),
    true,
    0.76,
  ),
  // A moon over the city at night: stars above, a magenta and cyan horizon below.
  "scene-night-shift": cssLook(
    [
      "radial-gradient(circle at 84% 15%, rgba(255, 242, 216, 0.55) 0 2.2%, rgba(255, 242, 216, 0) 2.6%)",
      "radial-gradient(circle at 84% 15%, rgba(255, 232, 192, 0.2), transparent 18%)",
      STARS,
      "linear-gradient(180deg, transparent 58%, rgba(255, 63, 143, 0.16) 80%, rgba(255, 120, 90, 0.24) 100%)",
      "radial-gradient(ellipse 70% 30% at 50% 100%, rgba(255, 63, 143, 0.32), transparent 70%)",
      "radial-gradient(ellipse 40% 25% at 15% 95%, rgba(64, 216, 255, 0.18), transparent 70%)",
      "linear-gradient(180deg, #04061a 0%, #100e33 35%, #2a1550 68%, #5a2160 100%)",
    ].join(", "),
    true,
    0.74,
  ),
  // Clear shallow water: the sun's glare, glints on the surface and a sandy floor.
  "scene-lagoon": cssLook(
    [
      "radial-gradient(ellipse 60% 35% at 80% -8%, rgba(255, 252, 230, 0.55), transparent 70%)",
      "radial-gradient(ellipse 30% 12% at 24% 58%, rgba(255, 255, 255, 0.16), transparent 70%)",
      "radial-gradient(ellipse 40% 14% at 70% 74%, rgba(255, 255, 255, 0.12), transparent 70%)",
      "radial-gradient(ellipse 22% 8% at 46% 40%, rgba(255, 255, 255, 0.12), transparent 70%)",
      "radial-gradient(ellipse 90% 35% at 50% 112%, rgba(255, 236, 190, 0.5), transparent 70%)",
      "linear-gradient(180deg, #b8f5ea 0%, #6fd8d8 30%, #36b3c9 65%, #2a98b8 100%)",
    ].join(", "),
    false,
    0.76,
  ),
  // Above the clouds: the sun high on the right, a bank of cloud rolling along the foot.
  "scene-cloud-sea": cssLook(
    [
      "radial-gradient(circle at 78% 14%, rgba(255, 255, 240, 0.7) 0 2.6%, rgba(255, 255, 240, 0) 3.2%)",
      "radial-gradient(circle at 78% 14%, rgba(255, 255, 244, 0.35), transparent 40%)",
      "radial-gradient(ellipse 25% 7% at 30% 60%, rgba(255, 255, 255, 0.35), transparent 70%)",
      "radial-gradient(ellipse 35% 14% at 14% 88%, rgba(255, 255, 255, 0.9), transparent 70%)",
      "radial-gradient(ellipse 40% 16% at 46% 94%, rgba(255, 255, 255, 0.85), transparent 70%)",
      "radial-gradient(ellipse 35% 14% at 82% 90%, rgba(255, 255, 255, 0.9), transparent 70%)",
      "radial-gradient(ellipse 60% 20% at 60% 102%, rgba(255, 255, 255, 0.95), transparent 70%)",
      "linear-gradient(180deg, #0b3aa6 0%, #2a68cf 35%, #6aa0e8 70%, #b6d3f4 100%)",
    ].join(", "),
    false,
    0.74,
  ),
};

/**
 * The look that shows: the operator's [chosen] saved backdrop, nothing when
 * they turned it off, else the worn theme's own ([themeLook]). An id that is
 * gone, or a file that shows nothing, falls back to the theme's.
 */
export function shownLook(chosen: string | null, saved: readonly SavedBackdrop[], themeLook: Look | null): Look | null {
  if (chosen === BACKDROP_OFF) return null;
  if (chosen !== null) {
    const found = saved.find((b) => b.id === chosen)?.look;
    if (found) return found;
  }
  return themeLook;
}
