// The dates the Inputs group's DateTimeInput and DateRange read and write:
// ISO 8601 text, never a Date, so nothing shifts with the time zone. A date
// is `YYYY-MM-DD`, a time `HH:MM`, a date and time `YYYY-MM-DDTHH:MM:00` (as
// A2UI's own DateTimeInput writes it). A value from the data model is read
// leniently: seconds, fractions and a zone are dropped without shifting.

/** What a DateTimeInput picks: A2UI's enableDate / enableTime, a date alone when neither is set. */
export type DateMode = "date" | "time" | "datetime";

export function dateMode(enableDate: unknown, enableTime: unknown): DateMode {
  const time = enableTime === true;
  const date = enableDate === true || (enableDate !== false && !time);
  return date && time ? "datetime" : time ? "time" : "date";
}

const DATE = /^(\d{4})-(\d{2})-(\d{2})/;
const TIME = /^(\d{2}):(\d{2})(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?$/;

/** [text]'s date as `YYYY-MM-DD` when it starts with a real calendar day (no 30 February), else null. */
function datePart(text: string): string | null {
  const m = DATE.exec(text);
  if (!m) return null;
  const [year, month, day] = [Number(m[1]), Number(m[2]), Number(m[3])];
  if (month < 1 || month > 12 || day < 1) return null;
  const days = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return day <= days ? m[0] : null;
}

/** [text] as `HH:MM` when it is a time of day, seconds and a zone dropped, else null. */
function timePart(text: string): string | null {
  const m = TIME.exec(text);
  if (!m) return null;
  return Number(m[1]) <= 23 && Number(m[2]) <= 59 ? `${m[1]}:${m[2]}` : null;
}

/**
 * [value] in the form a [mode] field shows: `YYYY-MM-DD`, `HH:MM` or
 * `YYYY-MM-DDTHH:MM`; "" for anything that is not one. A date given to a
 * date-and-time field is that day at midnight; a date and time given to a
 * date or time field keeps its own part.
 */
export function readIso(value: unknown, mode: DateMode): string {
  if (typeof value !== "string") return "";
  const text = value.trim();
  const t = text.indexOf("T");
  const date = datePart(t >= 0 ? text.slice(0, t) : text);
  const time = t >= 0 ? timePart(text.slice(t + 1)) : date === null ? timePart(text) : null;
  if (t >= 0 && (date === null || time === null)) return "";
  if (t < 0 && date !== null && text.length !== 10) return "";
  switch (mode) {
    case "date":
      return date ?? "";
    case "time":
      return time ?? "";
    case "datetime":
      return date === null ? "" : `${date}T${time ?? "00:00"}`;
  }
}

/** What a [mode] field writes for [shown], the text its control holds; "" for empty. */
export function writeIso(shown: string, mode: DateMode): string {
  const read = readIso(shown, mode);
  return read && mode === "datetime" ? `${read}:00` : read;
}

/** The earliest and latest a [mode] field allows, each "" when unset; swapped when given the wrong way round. */
export function dateBounds(min: unknown, max: unknown, mode: DateMode): { min: string; max: string } {
  const lo = readIso(min, mode);
  const hi = readIso(max, mode);
  return lo && hi && lo > hi ? { min: hi, max: lo } : { min: lo, max: hi };
}

/** [shown] held inside [bounds]; "" stays "" (nothing picked). Same-form ISO text orders as it sorts. */
export function clampIso(shown: string, bounds: { min: string; max: string }): string {
  if (!shown) return shown;
  if (bounds.min && shown < bounds.min) return bounds.min;
  if (bounds.max && shown > bounds.max) return bounds.max;
  return shown;
}

/** A DateRange's value: two dates, each "" until picked. */
export type DateRangeValue = { start: string; end: string };

/** [value] as a DateRange holds it: `{start, end}` dates, each "" when missing or not a date, as given (see `reversed`). */
export function readRange(value: unknown): DateRangeValue {
  const v = value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
  return { start: readIso(v.start, "date"), end: readIso(v.end, "date") };
}

/** Whether [range] ends before it starts. */
export const reversed = (range: DateRangeValue): boolean => range.start !== "" && range.end !== "" && range.start > range.end;

/**
 * What each end's picker offers: the start up to the end, the end from the
 * start, both inside [bounds], so the system picker cannot turn the range
 * inside out. A reversed range offers each end just [bounds].
 */
export function edgeBounds(range: DateRangeValue, bounds: { min: string; max: string }): { start: { min: string; max: string }; end: { min: string; max: string } } {
  if (reversed(range)) return { start: bounds, end: bounds };
  return { start: { min: bounds.min, max: range.end || bounds.max }, end: { min: range.start || bounds.min, max: bounds.max } };
}

/**
 * [range] with its [edge] set to [picked], held inside [bounds]. The other
 * end is never moved: an end typed before the start stays as typed, and the
 * DateRange says the range is reversed, so the operator fixes the end they
 * meant to.
 */
export function pickRange(range: DateRangeValue, edge: "start" | "end", picked: string, bounds: { min: string; max: string }): DateRangeValue {
  const day = clampIso(readIso(picked, "date"), bounds);
  return edge === "start" ? { start: day, end: range.end } : { start: range.start, end: day };
}
