// How a thread row is laid out: which parts it shows, on which line, at
// which side of it and in what order, and how tightly the rows pack. Stored
// as the `threadRows` setting; Settings > Sidebar edits it.
import { copiedLines, lineParts, sameLines, storedLines, type FixedLines, type PartLine } from "../lib/partLayout.ts";
import { useStore } from "../store.ts";

export { lineParts };

/**
 * What a row can show, in the order the editor lists what is off the row.
 * `agentState` is a running turn's spinner, else the moon of a thread with no
 * agent up: every preset has it at the row's bottom right. A send that did
 * not go, setup and a wake are not parts: every row says them at the end of
 * its title's line (RowEnd).
 */
export const ROW_ITEMS = ["provider", "title", "agentState", "ci", "diff", "state", "repo", "branch", "request", "ticket", "time", "active", "model"] as const;
export type RowItem = (typeof ROW_ITEMS)[number];

export type RowLine = PartLine<RowItem>;

export const ROW_DENSITIES = ["compact", "comfortable", "roomy"] as const;
export type RowDensity = (typeof ROW_DENSITIES)[number];

/** As many lines as the operator adds. Every line holds at least one part, each part is on the row once at most, and the title is always on it. */
export type RowLayout = { lines: RowLine[]; density: RowDensity };

/**
 * The stored layout's version: 2 since `ticket` became a part. A layout
 * stored before has its tickets put back where they were drawn then, on a
 * line of their own under the rest (withTicket); one stored since keeps
 * them off the row when they were taken off.
 */
const ROW_LAYOUT_VERSION = 2;

/** The layouts to start from. None shows a fact twice. */
export const ROW_PRESETS = {
  standard: [
    { start: ["title"], end: ["ci", "diff"] },
    { start: ["provider", "state", "branch"], end: ["ticket", "request", "agentState"] },
  ],
  oneLine: [{ start: ["provider", "title"], end: ["ci", "diff", "agentState"] }],
  twoLines: [
    { start: ["provider", "title"], end: ["ci", "diff"] },
    { start: ["branch"], end: ["ticket", "request", "agentState"] },
  ],
  detailed: [
    { start: ["provider", "title"], end: ["ci", "diff"] },
    { start: ["state", "branch"], end: ["model", "ticket", "request", "agentState"] },
  ],
  // The work on the second line, the agent on the third, so each has more room.
  detailedExtended: [
    { start: ["provider", "title"], end: ["ci", "diff"] },
    { start: ["branch"], end: ["ticket", "request"] },
    { start: ["state", "model"], end: ["active", "agentState"] },
  ],
} as const satisfies Record<string, FixedLines<RowItem>>;
export type RowPreset = keyof typeof ROW_PRESETS;
export const ROW_PRESET_NAMES = Object.keys(ROW_PRESETS) as RowPreset[];

export const DEFAULT_ROW_LAYOUT: RowLayout = { lines: copiedLines<RowItem>(ROW_PRESETS.standard), density: "comfortable" };

/**
 * Stored lines with the parts that were renamed under their names now:
 * `asleep` is `agentState`, which says working too; `activity` showed the
 * diff when quiet, so the diff takes its place (a layout that has both
 * keeps its own diff, and loses `activity`).
 */
function renamedParts(raw: unknown): unknown {
  if (!Array.isArray(raw)) return raw;
  const hasDiff = raw.some((line) => [line?.start, line?.end].some((parts) => Array.isArray(parts) && parts.includes("diff")));
  const renamed = (part: unknown) => (part === "asleep" ? "agentState" : part === "activity" && !hasDiff ? "diff" : part);
  const side = (parts: unknown) => (Array.isArray(parts) ? parts.map(renamed) : parts);
  return raw.map((line) => (line && typeof line === "object" ? { ...line, start: side(line.start), end: side(line.end) } : line));
}

/** [lines] with the ticket on a second line of its own, or at the last line's end when there is one already, so an old row grows no taller. */
function withTicket(lines: RowLine[]): RowLine[] {
  if (lines.length < 2) return [...lines, { start: ["ticket"], end: [] }];
  return lines.map((line, i) => (i === lines.length - 1 ? { ...line, end: ["ticket", ...line.end] } : line));
}

/**
 * A stored `threadRows` as a layout a row can draw: parts this client does
 * not know are dropped, a part named twice counts once, empty lines go, and
 * a layout that lost its title gets it back at the start. Anything else
 * reads as the default.
 */
export function rowLayoutOf(stored: unknown): RowLayout {
  if (!stored || typeof stored !== "object" || Array.isArray(stored)) return DEFAULT_ROW_LAYOUT;
  const { lines: rawLines, density: rawDensity, v } = stored as { lines?: unknown; density?: unknown; v?: unknown };
  const density = ROW_DENSITIES.find((d) => d === rawDensity) ?? DEFAULT_ROW_LAYOUT.density;
  const lines = storedLines(renamedParts(rawLines), ROW_ITEMS);
  if (!lines) return { lines: DEFAULT_ROW_LAYOUT.lines, density };
  if (!lines.some((line) => lineParts(line).includes("title"))) lines[0]!.start.unshift("title");
  const placed = v === ROW_LAYOUT_VERSION || lines.some((line) => lineParts(line).includes("ticket"));
  return { lines: placed ? lines : withTicket(lines), density };
}

let last: { stored: unknown; layout: RowLayout } = { stored: undefined, layout: DEFAULT_ROW_LAYOUT };

/** The layout every row draws. Rows share one reading of the stored value, so a row redraws for it only when it changes. */
export function useRowLayout(): RowLayout {
  return useStore((s) => {
    const stored = s.settings.threadRows;
    if (last.stored !== stored) last = { stored, layout: rowLayoutOf(stored) };
    return last.layout;
  });
}

/**
 * An archived row's own lines, so the Archive reads as one even list however
 * little is kept of a thread: the title, age and branch always have something
 * to say, and the parts that may not sit where they leave no hole. One line
 * when the list's own rows are.
 */
export function archivedRowLayout(chosen: RowLayout): RowLayout {
  const lines: RowLine[] =
    chosen.lines.length === 1
      ? [{ start: ["provider", "title"], end: ["diff", "active"] }]
      : [
          { start: ["title"], end: ["active"] },
          { start: ["branch"], end: ["diff", "provider"] },
        ];
  return { lines, density: chosen.density };
}

/** What to store for [layout]: null, which clears the setting, when it is the default. */
export function storedRowLayout(layout: RowLayout): (RowLayout & { v: number }) | null {
  return sameLines(layout.lines, DEFAULT_ROW_LAYOUT.lines) && layout.density === DEFAULT_ROW_LAYOUT.density ? null : { ...layout, v: ROW_LAYOUT_VERSION };
}

/** The preset [layout]'s lines are, if any. */
export function presetOf(layout: RowLayout): RowPreset | undefined {
  return ROW_PRESET_NAMES.find((name) => sameLines<RowItem>(layout.lines, ROW_PRESETS[name]));
}

export const presetLayout = (preset: RowPreset, density: RowDensity): RowLayout => ({ lines: copiedLines<RowItem>(ROW_PRESETS[preset]), density });

/**
 * When a sub-thread row's lines past its title's show: on the open one
 * alone, so the group stays one line a thread, or on every one.
 */
export const SUB_ROW_DETAILS = ["open", "always"] as const;
export type SubRowDetail = (typeof SUB_ROW_DETAILS)[number];

/**
 * How a sub-thread row is laid out, under a coordinator or a bot: the same
 * parts as a thread row, and when the lines past the title's show. Its density is the list's own. Stored as `subThreadRows`.
 */
export type SubRowLayout = { lines: RowLine[]; detail: SubRowDetail };

/** The layouts to start from; Simple is the row as it has always been. A closed sub-thread shows its title's line alone, so its spinner is there. */
export const SUB_ROW_PRESETS = {
  simple: [
    { start: ["provider", "title"], end: ["agentState"] },
    { start: ["state", "branch"], end: [] },
  ],
  minimal: [{ start: ["title"], end: ["agentState"] }],
  oneLine: [{ start: ["provider", "title"], end: ["ci", "diff", "agentState"] }],
  detailed: [
    { start: ["provider", "title"], end: ["ci", "diff", "agentState"] },
    { start: ["state", "branch"], end: ["request"] },
  ],
} as const satisfies Record<string, FixedLines<RowItem>>;
export type SubRowPreset = keyof typeof SUB_ROW_PRESETS;
export const SUB_ROW_PRESET_NAMES = Object.keys(SUB_ROW_PRESETS) as SubRowPreset[];

export const DEFAULT_SUB_ROW_LAYOUT: SubRowLayout = { lines: copiedLines<RowItem>(SUB_ROW_PRESETS.simple), detail: "open" };

/** A stored `subThreadRows` as a layout a sub-thread row can draw, read as a thread row's is; anything else is the default. */
export function subRowLayoutOf(stored: unknown): SubRowLayout {
  if (!stored || typeof stored !== "object" || Array.isArray(stored)) return DEFAULT_SUB_ROW_LAYOUT;
  const { lines: rawLines, detail: rawDetail } = stored as { lines?: unknown; detail?: unknown };
  const detail = SUB_ROW_DETAILS.find((d) => d === rawDetail) ?? DEFAULT_SUB_ROW_LAYOUT.detail;
  const lines = storedLines(renamedParts(rawLines), ROW_ITEMS);
  if (!lines) return { lines: DEFAULT_SUB_ROW_LAYOUT.lines, detail };
  if (!lines.some((line) => lineParts(line).includes("title"))) lines[0]!.start.unshift("title");
  return { lines, detail };
}

let lastSub: { stored: unknown; layout: SubRowLayout } = { stored: undefined, layout: DEFAULT_SUB_ROW_LAYOUT };

/** The layout every sub-thread row draws, read once for them all. */
export function useSubRowLayout(): SubRowLayout {
  return useStore((s) => {
    const stored = s.settings.subThreadRows;
    if (lastSub.stored !== stored) lastSub = { stored, layout: subRowLayoutOf(stored) };
    return lastSub.layout;
  });
}

/** What to store for [layout]: null, which clears the setting, when it is the default. */
export function storedSubRowLayout(layout: SubRowLayout): SubRowLayout | null {
  return sameLines(layout.lines, DEFAULT_SUB_ROW_LAYOUT.lines) && layout.detail === DEFAULT_SUB_ROW_LAYOUT.detail ? null : layout;
}

/** The sub-thread preset [layout]'s lines are, if any. */
export function subPresetOf(layout: SubRowLayout): SubRowPreset | undefined {
  return SUB_ROW_PRESET_NAMES.find((name) => sameLines<RowItem>(layout.lines, SUB_ROW_PRESETS[name]));
}

/** The lines a sub-thread row draws: past its title's only when open, unless they always show. */
export function subRowLines(layout: SubRowLayout, open: boolean): RowLayout {
  const lines = layout.detail === "always" || open ? layout.lines : layout.lines.filter((line) => lineParts(line).includes("title"));
  return { lines, density: DEFAULT_ROW_LAYOUT.density };
}
