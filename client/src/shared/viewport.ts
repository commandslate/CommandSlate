// The device sizes a Browser page is laid out at: `browser_act` viewport, the
// Browser's Sizes canvas and `browser_sizes` all read them here.

export const PRESETS = {
  phone_small: [320, 568],
  phone: [390, 844],
  tablet: [768, 1024],
  laptop: [1280, 800],
  desktop: [1440, 900],
} as const satisfies Record<string, readonly [number, number]>;

export type PresetName = keyof typeof PRESETS;
export const PRESET_NAMES = Object.keys(PRESETS) as PresetName[];

export const FIT = "fit";
const MIN_SIDE = 200;
const MAX_SIDE = 4096;

/** A fixed page size in CSS pixels; [name] is the wire name an agent gets back. */
export type Viewport = { width: number; height: number; name: string };

const accepted = (given: string | null): string =>
  `${given === null ? "" : `"${given}" is not a viewport. `}Give preset as one of ${PRESET_NAMES.map((p) => `"${p}"`).join(", ")} or "${FIT}", or width and height in CSS pixels.`;

/** A preset, "fit" (null: fill the Browser) or WIDTHxHEIGHT; anything else is an error sentence. */
export function parseViewport(preset: unknown, width: unknown, height: unknown): { viewport: Viewport | null } | { error: string } {
  const named = typeof preset === "string" ? preset.trim().toLowerCase() : "";
  if (named) {
    if (named === FIT) return { viewport: null };
    const id = named.replace(/-/g, "_");
    if (id in PRESETS) {
      const [w, h] = PRESETS[id as PresetName];
      return { viewport: { width: w, height: h, name: id } };
    }
    const match = /^(\d+)\s*[x×]\s*(\d+)$/.exec(named);
    if (match) return parseViewport(null, Number(match[1]), Number(match[2]));
    return { error: accepted(named) };
  }
  const w = typeof width === "number" ? width : null;
  const h = typeof height === "number" ? height : null;
  if (w === null && h === null) return { error: accepted(null) };
  if (w === null || h === null) return { error: "viewport needs both width and height, in CSS pixels." };
  if (w < MIN_SIDE || h < MIN_SIDE || w > MAX_SIDE || h > MAX_SIDE) {
    return { error: `viewport width and height must each be between ${MIN_SIDE} and ${MAX_SIDE} CSS pixels.` };
  }
  return { viewport: { width: w, height: h, name: `${Math.round(w)}x${Math.round(h)}` } };
}
