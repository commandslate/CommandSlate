// How the card a turn leaves when it changed files is laid out
// (chat/_components/TurnChanges.tsx): which parts it shows, on which line,
// at which side of it and in what order, and how tightly it packs. Stored as
// the `turnCard` setting; Settings > Chat edits it.
import { copiedLines, lineParts, sameLines, storedLines, type FixedLines, type PartLine } from "../../lib/partLayout.ts";
import { useStore } from "../../store.ts";

/**
 * What the card can show, in the order the editor lists what is off it:
 * its mark, "6 files changed", the lines added and removed, a bar of their
 * split, a chip per repo, and its two buttons.
 */
export const CARD_ITEMS = ["icon", "summary", "count", "bar", "repos", "changes", "turn"] as const;
export type CardItem = (typeof CARD_ITEMS)[number];

export type CardLine = PartLine<CardItem>;

export const CARD_DENSITIES = ["compact", "comfortable", "roomy"] as const;
export type CardDensity = (typeof CARD_DENSITIES)[number];

export const MAX_CARD_LINES = 3;

/** Every line holds at least one part, each part is on the card once at most, and the summary is always on it. */
export type CardLayout = { lines: CardLine[]; density: CardDensity };

export const CARD_PRESETS = {
  card: [
    { start: ["icon", "summary", "count"], end: ["changes", "turn"] },
    { start: ["repos"], end: [] },
  ],
  oneLine: [{ start: ["icon", "summary", "count", "repos"], end: ["changes", "turn"] }],
  minimal: [{ start: ["summary", "count"], end: ["changes"] }],
} as const satisfies Record<string, FixedLines<CardItem>>;
export type CardPreset = keyof typeof CARD_PRESETS;
export const CARD_PRESET_NAMES = Object.keys(CARD_PRESETS) as CardPreset[];

export const DEFAULT_CARD_LAYOUT: CardLayout = { lines: copiedLines<CardItem>(CARD_PRESETS.card), density: "comfortable" };

/**
 * A stored `turnCard` as a layout the card can draw: parts this client does
 * not know are dropped, a part named twice counts once, empty lines go, and
 * a layout that lost its summary gets it back at the start. Anything else
 * reads as the default.
 */
export function cardLayoutOf(stored: unknown): CardLayout {
  if (!stored || typeof stored !== "object" || Array.isArray(stored)) return DEFAULT_CARD_LAYOUT;
  const { lines: rawLines, density: rawDensity } = stored as { lines?: unknown; density?: unknown };
  const density = CARD_DENSITIES.find((d) => d === rawDensity) ?? DEFAULT_CARD_LAYOUT.density;
  const lines = storedLines(rawLines, CARD_ITEMS, MAX_CARD_LINES);
  if (!lines) return { lines: DEFAULT_CARD_LAYOUT.lines, density };
  if (!lines.some((line) => lineParts(line).includes("summary"))) lines[0]!.start.unshift("summary");
  return { lines, density };
}

let last: { stored: unknown; layout: CardLayout } = { stored: undefined, layout: DEFAULT_CARD_LAYOUT };

/** The layout every card draws. Cards share one reading of the stored value, so one redraws for it only when it changes. */
export function useCardLayout(): CardLayout {
  return useStore((s) => {
    const stored = s.settings.turnCard;
    if (last.stored !== stored) last = { stored, layout: cardLayoutOf(stored) };
    return last.layout;
  });
}

/** What to store for [layout]: null, which clears the setting, when it is the default. */
export function storedCardLayout(layout: CardLayout): CardLayout | null {
  return sameLines(layout.lines, DEFAULT_CARD_LAYOUT.lines) && layout.density === DEFAULT_CARD_LAYOUT.density ? null : layout;
}

/** The preset [layout]'s lines are, if any. */
export function cardPresetOf(layout: CardLayout): CardPreset | undefined {
  return CARD_PRESET_NAMES.find((name) => sameLines<CardItem>(layout.lines, CARD_PRESETS[name]));
}

export const cardPresetLayout = (preset: CardPreset, density: CardDensity): CardLayout => ({ lines: copiedLines<CardItem>(CARD_PRESETS[preset]), density });
