// Colour maths for decks: mixing, HSL and contrast. A colour is four 0..1
// floats; only `toCss` and `toHex` round to 8 bits.

export type Rgba = { r: number; g: number; b: number; a: number };

export const BLACK: Rgba = { r: 0, g: 0, b: 0, a: 1 };
export const WHITE: Rgba = { r: 1, g: 1, b: 1, a: 1 };

/** `#rgb`, `#rrggbb`, `#aarrggbb` (the theme files' order) or `rgb[a](…)`; null for anything else. */
export function parseColour(raw: string): Rgba | null {
  const text = raw.trim();
  const fn = /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*(?:,\s*([\d.]+)\s*)?\)$/i.exec(text);
  if (fn) return { r: Number(fn[1]) / 255, g: Number(fn[2]) / 255, b: Number(fn[3]) / 255, a: fn[4] === undefined ? 1 : Number(fn[4]) };
  let hex = text.replace(/^#/, "");
  if (!/^[0-9a-f]+$/i.test(hex)) return null;
  if (hex.length === 3) hex = [...hex].map((c) => c + c).join("");
  if (hex.length === 6) hex = `ff${hex}`;
  if (hex.length !== 8) return null;
  const at = (i: number) => parseInt(hex.slice(i, i + 2), 16) / 255;
  return { a: at(0), r: at(2), g: at(4), b: at(6) };
}

/** An ARGB hex literal, `0xFFrrggbb`. */
export function argb(value: number): Rgba {
  return { a: ((value >>> 24) & 0xff) / 255, r: ((value >>> 16) & 0xff) / 255, g: ((value >>> 8) & 0xff) / 255, b: (value & 0xff) / 255 };
}

const byte = (v: number) => Math.min(255, Math.max(0, Math.round(v * 255)));

/** `#rrggbb` when opaque, else `rgba(r, g, b, a)`, as the desktop tokens are written. */
export function toCss(c: Rgba): string {
  if (byte(c.a) === 255) return toHex(c);
  return `rgba(${byte(c.r)}, ${byte(c.g)}, ${byte(c.b)}, ${(byte(c.a) / 255).toFixed(3)})`;
}

/** `#rrggbb`, alpha dropped. */
export function toHex(c: Rgba): string {
  return `#${[c.r, c.g, c.b].map((v) => byte(v).toString(16).padStart(2, "0")).join("")}`;
}

/** `withValues(alpha:)`. */
export const withAlpha = (c: Rgba, a: number): Rgba => ({ ...c, a });

/** `Color.lerp`, in its own float order (`a * (1 - t) + b * t`), since a half-way channel rounds by it. */
export function lerp(a: Rgba, b: Rgba, t: number): Rgba {
  const at = (x: number, y: number) => Math.min(1, Math.max(0, x * (1 - t) + y * t));
  return { r: at(a.r, b.r), g: at(a.g, b.g), b: at(a.b, b.b), a: at(a.a, b.a) };
}

/** `Color.alphaBlend`: [fg] painted over [bg]. */
export function alphaBlend(fg: Rgba, bg: Rgba): Rgba {
  const alpha = fg.a;
  if (alpha === 0) return bg;
  const inv = 1 - alpha;
  if (bg.a === 1) return { r: fg.r * alpha + bg.r * inv, g: fg.g * alpha + bg.g * inv, b: fg.b * alpha + bg.b * inv, a: 1 };
  const back = bg.a * inv;
  const out = alpha + back;
  return { r: (fg.r * alpha + bg.r * back) / out, g: (fg.g * alpha + bg.g * back) / out, b: (fg.b * alpha + bg.b * back) / out, a: out };
}

export function luminance(c: Rgba): number {
  const lin = (v: number) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
  return 0.2126 * lin(c.r) + 0.7152 * lin(c.g) + 0.0722 * lin(c.b);
}

type Hsl = { a: number; h: number; s: number; l: number };

/** `HSLColor.fromColor`, which reads the 8-bit channels. */
export function toHsl(colour: Rgba): Hsl {
  const q = (v: number) => byte(v) / 255;
  const c = { r: q(colour.r), g: q(colour.g), b: q(colour.b), a: q(colour.a) };
  const max = Math.max(c.r, c.g, c.b);
  const min = Math.min(c.r, c.g, c.b);
  const delta = max - min;
  let h = 0;
  if (max !== 0 && delta !== 0) {
    if (max === c.r) h = 60 * ((((c.g - c.b) / delta) % 6) + 6) % 360;
    else if (max === c.g) h = 60 * ((c.b - c.r) / delta + 2);
    else h = 60 * ((c.r - c.g) / delta + 4);
  }
  if (Number.isNaN(h)) h = 0;
  const l = (max + min) / 2;
  // Black and white have no saturation: the division would be 0 / 0.
  const s = l === 0 || l === 1 ? 0 : Math.min(1, Math.max(0, delta / (1 - Math.abs(2 * l - 1))));
  return { a: c.a, h, s, l };
}

/** `HSLColor.toColor`, which rounds each channel to 8 bits. */
export function fromHsl({ a, h, s, l }: Hsl): Rgba {
  const chroma = (1 - Math.abs(2 * l - 1)) * s;
  const second = chroma * (1 - Math.abs(((h / 60) % 2) - 1));
  const match = l - chroma / 2;
  const [r, g, b] =
    h < 60 ? [chroma, second, 0] : h < 120 ? [second, chroma, 0] : h < 180 ? [0, chroma, second] : h < 240 ? [0, second, chroma] : h < 300 ? [second, 0, chroma] : [chroma, 0, second];
  const q = (v: number) => byte(v) / 255;
  return { r: q(r + match), g: q(g + match), b: q(b + match), a: q(a) };
}

/** `HSLColor.withLightness`, then back to a colour. */
export function withLightness(c: Rgba, l: number): Rgba {
  return fromHsl({ ...toHsl(c), l });
}

export function lightnessOf(c: Rgba): number {
  return toHsl(c).l;
}

export const TEXT_CONTRAST = 4.5;
export const NON_TEXT_CONTRAST = 3;

export function contrast(a: Rgba, b: Rgba): number {
  const la = luminance(a);
  const lb = luminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

/** A translucent colour is measured as it paints over each backdrop. */
export function worst(c: Rgba, backdrops: readonly Rgba[]): number {
  let low = Infinity;
  for (const bg of backdrops) low = Math.min(low, contrast(alphaBlend(c, bg), bg));
  return low;
}

/** [c], or the nearest colour of its hue reaching [min] on every backdrop, walking lightness away from them. */
export function legible(c: Rgba, backdrops: readonly Rgba[], dark: boolean, min = TEXT_CONTRAST): Rgba {
  if (worst(c, backdrops) >= min) return c;
  const hsl = toHsl(c);
  let best = c;
  for (let i = 1; i <= 100; i++) {
    const l = Math.min(1, Math.max(0, dark ? hsl.l + i * 0.01 : hsl.l - i * 0.01));
    best = fromHsl({ ...hsl, l });
    if (worst(best, backdrops) >= min) return best;
    if (l === 0 || l === 1) break;
  }
  return best;
}

/** Of [inks], the one that reads best on [fill]. */
export function bestInk(fill: Rgba, inks: readonly Rgba[]): Rgba {
  let pick = inks[0]!;
  let high = contrast(pick, fill);
  for (const ink of inks.slice(1)) {
    const r = contrast(ink, fill);
    if (r > high) {
      high = r;
      pick = ink;
    }
  }
  return pick;
}
