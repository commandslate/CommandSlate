// A colour as a person writes it in CSS hex, `#rgb` or `#rrggbb`, and what
// the swatch and colour input need from it.
import { contrast, parseColour, TEXT_CONTRAST, toHex, type Rgba } from "./colour.ts";

const HEX = /^#?(?:[0-9a-f]{3}|[0-9a-f]{6})$/i;

/** [text] as an opaque colour when it is `#rgb` or `#rrggbb` (the `#` optional); null otherwise. */
export function parseHex(text: unknown): Rgba | null {
  if (typeof text !== "string" || !HEX.test(text.trim())) return null;
  return parseColour(text.trim());
}

/** [text] as `#rrggbb` lowercase, the form a colour input and the data model hold; null when it is not hex. */
export function normalHex(text: unknown): string | null {
  const c = parseHex(text);
  return c ? toHex(c) : null;
}

/** [fg]'s contrast as text on [bg], to one place, and whether it meets WCAG AA for body text. */
export function textContrast(fg: Rgba, bg: Rgba): { ratio: string; pass: boolean } {
  const ratio = contrast(fg, bg);
  // Rounded down, so 4.46 never shows as a passing "4.5".
  return { ratio: (Math.floor(ratio * 10) / 10).toFixed(1), pass: ratio >= TEXT_CONTRAST };
}
