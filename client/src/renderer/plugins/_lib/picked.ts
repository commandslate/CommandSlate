// The files the operator gave a plugin, by picking them (cs.files.pick) or
// dropping them on its FileDrop. The plugin holds an opaque handle, never the
// path, and a handle reads only for the plugin it was given to: so a plugin reads
// what the operator handed it and nothing else on disk.

export type PickedFile = { handle: string; name: string; size: number | null; type: string };

type Entry = PickedFile & { plugin: string; path: string };

const picked = new Map<string, Entry>();

/** Enough handles that a long session of picks still reads, few enough that the map stays small. */
const MAX_PICKED = 200;

const TYPES: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  avif: "image/avif",
};

/** Gives [plugin] a handle on the file at [path]; what the plugin is told of it. */
export function givePicked(plugin: string, path: string, size: number | null = null): PickedFile {
  const name = path.split(/[\\/]/).pop() ?? path;
  const ext = name.includes(".") ? name.split(".").pop()!.toLowerCase() : "";
  const entry: Entry = { handle: crypto.randomUUID(), name, size, type: TYPES[ext] ?? "", plugin, path };
  picked.set(entry.handle, entry);
  while (picked.size > MAX_PICKED) picked.delete(picked.keys().next().value!);
  const { plugin: _p, path: _path, ...told } = entry;
  return told;
}

/** The path behind [handle], when [plugin] was given it. */
export function pickedPath(plugin: string, handle: unknown): string {
  const entry = typeof handle === "string" ? picked.get(handle) : undefined;
  if (!entry || entry.plugin !== plugin) throw new Error("that file was not picked or dropped for this plugin");
  return entry.path;
}

/** The largest side the pixels of a picked image come back at. */
const MAX_SAMPLE = 256;

/**
 * The picked image behind [handle], scaled so its longer side is at most
 * [side] pixels: its size as it is on disk, the sample's size, and the
 * sample's pixels as flat RGBA bytes, row by row.
 */
export async function pickedPixels(plugin: string, handle: unknown, side: unknown): Promise<{ width: number; height: number; sampleWidth: number; sampleHeight: number; pixels: number[] }> {
  const path = pickedPath(plugin, handle);
  const url = await window.commandslate.readPickedImage(path);
  if (!url) throw new Error("that file is not a png, jpg, gif, webp or avif image under 64 MB");
  const image = new Image();
  image.src = url;
  await image.decode();
  const longest = Math.min(MAX_SAMPLE, Math.max(8, typeof side === "number" && Number.isFinite(side) ? Math.floor(side) : 96));
  const scale = Math.min(1, longest / Math.max(image.naturalWidth, image.naturalHeight));
  const w = Math.max(1, Math.round(image.naturalWidth * scale));
  const h = Math.max(1, Math.round(image.naturalHeight * scale));
  const canvas = new OffscreenCanvas(w, h);
  const g = canvas.getContext("2d");
  if (!g) throw new Error("the image could not be drawn");
  g.drawImage(image, 0, 0, w, h);
  return { width: image.naturalWidth, height: image.naturalHeight, sampleWidth: w, sampleHeight: h, pixels: Array.from(g.getImageData(0, 0, w, h).data) };
}
