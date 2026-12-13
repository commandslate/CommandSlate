// The Inputs group's pure value logic: options read from a literal list or
// bound data, a stepper's steps, a TagInput's tags and a RangeSlider's two
// handles. Every reader takes whatever the data model holds and never
// throws; what it cannot read it drops.

/** One choice of a Select, SegmentedControl or RadioGroup. */
export type Option = { label: string; value: string };

/** The most options a choice control lists; past it the rest are dropped. */
export const MAX_OPTIONS = 500;

/**
 * [raw] as options: each `{label, value}` (a number value as its text, a
 * missing label as its value) or a bare string, duplicates of a value dropped.
 */
export function readOptions(raw: unknown): Option[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: Option[] = [];
  for (const item of raw) {
    let option: Option | null = null;
    if (typeof item === "string") option = { label: item, value: item };
    else if (item !== null && typeof item === "object" && !Array.isArray(item)) {
      const o = item as Record<string, unknown>;
      const value = typeof o.value === "string" ? o.value : typeof o.value === "number" && Number.isFinite(o.value) ? String(o.value) : null;
      if (value !== null) option = { value, label: typeof o.label === "string" && o.label !== "" ? o.label : value };
    }
    if (!option || seen.has(option.value)) continue;
    seen.add(option.value);
    out.push(option);
    if (out.length >= MAX_OPTIONS) break;
  }
  return out;
}

/** The options whose label or value holds [query], ignoring case and the spaces around it. */
export function filterOptions(options: Option[], query: string): Option[] {
  const q = query.trim().toLocaleLowerCase();
  if (!q) return options;
  return options.filter((o) => o.label.toLocaleLowerCase().includes(q) || o.value.toLocaleLowerCase().includes(q));
}

/** [raw] as picked values: a string is one, a list its strings; anything else none. */
export function readPicked(raw: unknown): string[] {
  if (typeof raw === "string") return raw === "" ? [] : [raw];
  if (Array.isArray(raw)) return [...new Set(raw.filter((v): v is string => typeof v === "string"))];
  return [];
}

/** [picked] with [value] taken out when it is in, else put in, in the options' order. */
export function togglePicked(picked: string[], value: string, options: Option[]): string[] {
  const next = picked.includes(value) ? picked.filter((v) => v !== value) : [...picked, value];
  const order = new Map(options.map((o, i) => [o.value, i]));
  return next.sort((a, b) => (order.get(a) ?? Infinity) - (order.get(b) ?? Infinity));
}

/** A finite number from [raw] (numeric text counts), else null. */
export function readNumber(raw: unknown): number | null {
  const n = typeof raw === "number" ? raw : typeof raw === "string" && raw.trim() !== "" ? Number(raw) : NaN;
  return Number.isFinite(n) ? n : null;
}

/** A stepper's or range slider's limits: min and max in order, and a step above zero (1 by default). */
export type NumberLimits = { min: number | null; max: number | null; step: number };

export function numberLimits(min: unknown, max: unknown, step: unknown): NumberLimits {
  let lo = readNumber(min);
  let hi = readNumber(max);
  if (lo !== null && hi !== null && lo > hi) [lo, hi] = [hi, lo];
  const s = readNumber(step);
  return { min: lo, max: hi, step: s !== null && s > 0 ? s : 1 };
}

/** How many decimal places [n] is written with, so a step of 0.1 adds without float noise. */
const places = (n: number): number => {
  const text = String(n);
  const e = text.indexOf("e-");
  if (e >= 0) return Number(text.slice(e + 2));
  const dot = text.indexOf(".");
  return dot < 0 ? 0 : text.length - dot - 1;
};

/** [n] rounded to [digits] places, as a number. */
const round = (n: number, digits: number): number => Number(n.toFixed(Math.min(digits, 12)));

/** [n] held inside [limits]. */
export function clampNumber(n: number, limits: NumberLimits): number {
  if (limits.min !== null && n < limits.min) return limits.min;
  if (limits.max !== null && n > limits.max) return limits.max;
  return n;
}

/** [n] on the step grid that starts at min (or 0), then held inside the limits. */
export function snapNumber(n: number, limits: NumberLimits): number {
  const base = limits.min ?? 0;
  const digits = Math.max(places(limits.step), places(base));
  const snapped = round(base + Math.round(round((n - base) / limits.step, 9)) * limits.step, digits);
  return clampNumber(snapped, limits);
}

/** The stepper's value one step up (+1) or down (-1) from [value], or from min (else 0) when it has none. */
export function stepNumber(value: number | null, direction: 1 | -1, limits: NumberLimits): number {
  if (value === null) return clampNumber(limits.min ?? 0, limits);
  return snapNumber(value + direction * limits.step, limits);
}

/** The most tags a TagInput holds unless it sets fewer. */
export const MAX_TAGS = 100;
/** The longest tag. */
export const MAX_TAG_LENGTH = 100;

/** [raw] as tags: trimmed strings, empty ones and repeats (ignoring case) dropped. */
export function readTags(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const tag = item.trim();
    const key = tag.toLocaleLowerCase();
    if (!tag || seen.has(key)) continue;
    seen.add(key);
    out.push(tag);
  }
  return out;
}

/**
 * [tags] with [text] added, or null when it cannot be: empty, already there
 * (ignoring case), over the length, at [max], or not one of [suggestions]
 * when free tags are off. A suggestion is added as the suggestion spells it.
 */
export function addTag(tags: string[], text: string, rules: { suggestions: string[]; allowCustom: boolean; max: number }): string[] | null {
  const tag = text.trim();
  if (!tag || tag.length > MAX_TAG_LENGTH || tags.length >= rules.max) return null;
  const key = tag.toLocaleLowerCase();
  if (tags.some((t) => t.toLocaleLowerCase() === key)) return null;
  const suggested = rules.suggestions.find((s) => s.toLocaleLowerCase() === key);
  if (suggested === undefined && !rules.allowCustom) return null;
  return [...tags, suggested ?? tag];
}

/** The suggestions holding [query] that are not already tags, ignoring case. */
export function tagSuggestions(suggestions: string[], tags: string[], query: string): string[] {
  const taken = new Set(tags.map((t) => t.toLocaleLowerCase()));
  const q = query.trim().toLocaleLowerCase();
  return suggestions.filter((s) => !taken.has(s.toLocaleLowerCase()) && (!q || s.toLocaleLowerCase().includes(q)));
}

/** A RangeSlider's limits: both ends known. */
export type RangeLimits = { min: number; max: number; step: number };

export function rangeLimits(min: unknown, max: unknown, step: unknown): RangeLimits {
  const l = numberLimits(min, max, step);
  const lo = l.min ?? 0;
  const hi = l.max ?? 100;
  return { min: lo, max: hi > lo ? hi : lo + 1, step: Math.min(l.step, (hi > lo ? hi : lo + 1) - lo) };
}

/** [raw] as a RangeSlider's `[low, high]`: on the step grid, inside the limits and in order; the whole range when it is not two numbers. */
export function readRange(raw: unknown, limits: RangeLimits): [number, number] {
  const pair = Array.isArray(raw) && raw.length === 2 ? raw.map(readNumber) : [null, null];
  const lim: NumberLimits = limits;
  const lo = pair[0] === null ? limits.min : snapNumber(pair[0], lim);
  const hi = pair[1] === null ? limits.max : snapNumber(pair[1], lim);
  return lo <= hi ? [lo, hi] : [hi, lo];
}

/** [range] with its [handle] (0 low, 1 high) moved to [to]: snapped, held inside the limits, and never past the other handle. */
export function moveHandle(range: [number, number], handle: 0 | 1, to: number, limits: RangeLimits): [number, number] {
  const at = snapNumber(to, limits);
  return handle === 0 ? [Math.min(at, range[1]), range[1]] : [range[0], Math.max(at, range[0])];
}
