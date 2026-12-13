// The pure parts of the deck catalog's interactive containers: a Hotkey's
// keys, read and held off the app's own shortcuts; a Splitter's share after
// a drag or a key; a Stepper's step kept inside its steps.

/** One non-modifier key and the modifiers held with it, as `lib/keybindings.ts` spells a chord. */
export type Chord = { key: string; control: boolean; shift: boolean; alt: boolean; meta: boolean };

/** The keys a Hotkey may name, as `chordOf` reports them; the catalog's pattern is built from the same list. */
const NAMED_KEYS = ["arrowup", "arrowdown", "arrowleft", "arrowright", "enter", "space", "backspace", "delete", "home", "end", "pageup", "pagedown"];
const FUNCTION_KEY = /^f(?:[1-9]|1[0-9]|2[0-4])$/;
const PRINTABLE = /^[a-z0-9,./;'[\]=`\\-]$/;

/**
 * A Hotkey's `keys` as the catalog takes them: modifiers joined by `+`
 * before one key, `mod` being Cmd on a Mac and Ctrl elsewhere. Lower case.
 */
export const HOTKEY_PATTERN = `^(?:(?:mod|ctrl|alt|shift|meta)\\+){0,4}(?:[a-z0-9,./;'\\[\\]=\`\\\\-]|f(?:[1-9]|1[0-9]|2[0-4])|${NAMED_KEYS.join("|")})$`;

/** `mod+shift+r` as a chord on this platform; null for anything the pattern does not take or a modifier named twice. */
export function parseHotkey(text: string, mac: boolean): Chord | null {
  if (!new RegExp(HOTKEY_PATTERN).test(text)) return null;
  const parts = text.split("+");
  const key = parts.pop()!;
  const chord: Chord = { key, control: false, shift: false, alt: false, meta: false };
  const seen = new Set<string>();
  for (const part of parts) {
    const field = part === "mod" ? (mac ? "meta" : "control") : part === "ctrl" ? "control" : (part as "alt" | "shift" | "meta");
    if (seen.has(field)) return null;
    seen.add(field);
    chord[field] = true;
  }
  return chord;
}

export const sameChord = (a: Chord, b: Chord) => a.key === b.key && a.control === b.control && a.shift === b.shift && a.alt === b.alt && a.meta === b.meta;

/**
 * The window's and the system's own chords no plugin may take, whatever the
 * Keyboard settings say: the Edit menu, Settings, quit, hide and minimise,
 * close, find, zoom, tab and window switching, full screen and the dev tools.
 */
export function systemChords(mac: boolean): Chord[] {
  const mod = (key: string, more: Partial<Chord> = {}): Chord => ({ key, control: !mac, meta: mac, shift: false, alt: false, ...more });
  const bare = (key: string, more: Partial<Chord> = {}): Chord => ({ key, control: false, meta: false, shift: false, alt: false, ...more });
  return [
    ...["c", "v", "x", "z", "y", "a", "q", "w", "h", "m", "n", ",", "f", "g", "r", "0", "=", "-", "`", "t"].map((k) => mod(k)),
    mod("z", { shift: true }),
    mod("v", { shift: true }),
    mod("v", { shift: true, alt: true }),
    mod("g", { shift: true }),
    mod("r", { shift: true }),
    mod("=", { shift: true }),
    mod("i", { alt: true }),
    mod("f", { control: true, meta: mac }),
    mod("h", { alt: true }),
    bare("f4", { alt: true }),
    bare("f11"),
    bare("f12"),
  ];
}

/** Why [chord] cannot be a Hotkey: it types, or it is one of [taken]; null when it may be. */
export function hotkeyRefusal(chord: Chord, taken: readonly Chord[]): "types" | "taken" | null {
  const command = chord.control || chord.meta;
  // A printable key with only Shift or Option types a character; a navigation key moves in a control.
  if (PRINTABLE.test(chord.key) && !command) return "types";
  if (NAMED_KEYS.includes(chord.key) && !command && !chord.alt) return "types";
  if (!FUNCTION_KEY.test(chord.key) && !PRINTABLE.test(chord.key) && !NAMED_KEYS.includes(chord.key)) return "types";
  return taken.some((t) => sameChord(t, chord)) ? "taken" : null;
}

/** `{key, control, …}` as `lib/keybindings.ts` stores a chord: `ctrl+alt+shift+meta+key`, the guard's form too. */
export function serializeChord(chord: Chord): string {
  return [chord.control && "ctrl", chord.alt && "alt", chord.shift && "shift", chord.meta && "meta", chord.key].filter(Boolean).join("+");
}

/** The share a Splitter's `value` may hold, before the panes' own size is known. */
export const MIN_SHARE = 0.1;
export const MAX_SHARE = 0.9;
export const DEFAULT_SHARE = 0.5;

/** The least a Splitter pane keeps, in px, by drag or key; both keep half when the split is smaller than two. */
export const MIN_PANE_PX = 120;

export type ShareBounds = { min: number; max: number };

/** How far the first pane of a [size] px split may shrink or grow, as a share: each pane keeps MIN_PANE_PX. */
export function shareBounds(size: number): ShareBounds {
  if (!(size > 0)) return { min: MIN_SHARE, max: MAX_SHARE };
  const min = Math.min(MIN_PANE_PX, size / 2) / size;
  return { min, max: 1 - min };
}

/** [share] held to [bounds]; anything that is not a number is the default. */
export function clampShare(share: unknown, bounds: ShareBounds = { min: MIN_SHARE, max: MAX_SHARE }): number {
  const n = typeof share === "string" && share.trim() !== "" ? Number(share) : share;
  if (typeof n !== "number" || !Number.isFinite(n)) return Math.min(bounds.max, Math.max(bounds.min, DEFAULT_SHARE));
  // Rounded last, so the data model holds 0.265 rather than 120/452; a pane may come out a fraction of a px short.
  return Math.round(Math.min(bounds.max, Math.max(bounds.min, n)) * 1000) / 1000;
}

/** The first pane's share after the seam moves [moved] px of a [size] px split, from [from]. */
export function shareAfterDrag(from: number, moved: number, size: number): number {
  if (!(size > 0)) return clampShare(from);
  return clampShare(from + moved / size, shareBounds(size));
}

/** [step] as an index into [count] steps: a whole number from 0 to count - 1, else 0. */
export function clampStep(step: unknown, count: number): number {
  const n = typeof step === "string" && step.trim() !== "" ? Number(step) : step;
  if (typeof n !== "number" || !Number.isFinite(n) || count <= 0) return 0;
  return Math.min(count - 1, Math.max(0, Math.trunc(n)));
}
