// The deck catalog's Calendar, as dates: a day is a whole number counted from
// 1970-01-01 (its "day number"), so stepping, weeks and months never trip on
// a clock change or a time zone. An event's dates are read as the plugin
// wrote them, on the reader's own calendar.

/** A day as its count from 1970-01-01. */
export type Day = number;

const MS_PER_DAY = 86_400_000;

/** The day number of a calendar date (month from 1). */
export const dayOf = (year: number, month: number, date: number): Day => Math.round(Date.UTC(year, month - 1, date) / MS_PER_DAY);

/** A day number's calendar date (month from 1). */
export function dateOf(day: Day): { year: number; month: number; date: number } {
  const d = new Date(day * MS_PER_DAY);
  return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, date: d.getUTCDate() };
}

/** The day of the week, 0 for Sunday to 6 for Saturday. 1970-01-01 was a Thursday. */
export const weekdayOf = (day: Day): number => (((day + 4) % 7) + 7) % 7;

const pad = (n: number, width = 2) => String(n).padStart(width, "0");

/** A day as `YYYY-MM-DD`, how the Calendar writes a date into an action's context. */
export function isoDay(day: Day): string {
  const { year, month, date } = dateOf(day);
  return `${pad(year, 4)}-${pad(month)}-${pad(date)}`;
}

/** Today on the reader's clock. */
export function today(now = new Date()): Day {
  return dayOf(now.getFullYear(), now.getMonth() + 1, now.getDate());
}

const DATE = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::\d{2}(?:\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?)?$/;

/**
 * A date or date and time the plugin wrote, as its day and, with a time, its
 * minutes past midnight: `2026-12-09`, `2026-12-09T14:30`, or with a zone
 * (`…Z`, `…+01:00`), which is moved onto the reader's clock first. Null for
 * anything else, or a date that does not exist (`2026-02-30`).
 */
export function parseWhen(value: unknown): { day: Day; minutes: number | null } | null {
  if (typeof value !== "string") return null;
  const m = DATE.exec(value.trim());
  if (!m) return null;
  const [year, month, date] = [Number(m[1]), Number(m[2]), Number(m[3])];
  if (month < 1 || month > 12 || date < 1 || date > 31) return null;
  const day = dayOf(year, month, date);
  const back = dateOf(day);
  if (back.month !== month || back.date !== date) return null;
  if (m[4] === undefined) return { day, minutes: null };
  const [hours, minutes] = [Number(m[4]), Number(m[5])];
  if (hours > 23 || minutes > 59) return null;
  if (m[6] === undefined) return { day, minutes: hours * 60 + minutes };
  const at = new Date(value.trim().replace(" ", "T"));
  if (Number.isNaN(at.getTime())) return null;
  return { day: today(at), minutes: at.getHours() * 60 + at.getMinutes() };
}

/** The first day of the week [day] falls in, for a week starting on [weekStart] (0 Sunday, 1 Monday). */
export const startOfWeek = (day: Day, weekStart: number): Day => day - ((weekdayOf(day) - weekStart + 7) % 7);

/** The seven days of the week [day] falls in. */
export function weekOf(day: Day, weekStart: number): Day[] {
  const first = startOfWeek(day, weekStart);
  return Array.from({ length: 7 }, (_, i) => first + i);
}

/**
 * A month as the Calendar lays it out: whole weeks from the one holding the
 * 1st to the one holding the last day, so the first and last rows carry the
 * neighbouring months' days. Four to six weeks of seven days.
 */
export function monthGrid(year: number, month: number, weekStart: number): Day[][] {
  const first = dayOf(year, month, 1);
  const last = dayOf(year, month + 1, 1) - 1;
  const weeks: Day[][] = [];
  for (let start = startOfWeek(first, weekStart); start <= last; start += 7) weeks.push(Array.from({ length: 7 }, (_, i) => start + i));
  return weeks;
}

/** [day] moved by [months], its date held to the new month's length (31 January plus one month is 28 or 29 February). */
export function addMonths(day: Day, months: number): Day {
  const { year, month, date } = dateOf(day);
  const index = year * 12 + (month - 1) + months;
  const [y, m] = [Math.floor(index / 12), (((index % 12) + 12) % 12) + 1];
  const length = dayOf(y, m + 1, 1) - dayOf(y, m, 1);
  return dayOf(y, m, Math.min(date, length));
}

/** An event as the Calendar places it: the days it covers and when it starts, if it has a time. */
export type Placed = { index: number; first: Day; last: Day; minutes: number | null };

/** The most days one event may cover; a longer one is cut to this, so a stray year-long event cannot fill every week. */
export const MAX_EVENT_DAYS = 62;

/**
 * [events] placed on days: `start` is required, `end` (the last day it
 * covers) is optional and never before the start. An event with no start it
 * can read is left out.
 */
export function placeEvents(events: readonly unknown[]): Placed[] {
  const placed: Placed[] = [];
  events.forEach((raw, index) => {
    if (raw === null || typeof raw !== "object") return;
    const event = raw as Record<string, unknown>;
    const start = parseWhen(event.start);
    if (!start) return;
    const end = parseWhen(event.end);
    const last = end && end.day >= start.day ? Math.min(end.day, start.day + MAX_EVENT_DAYS - 1) : start.day;
    placed.push({ index, first: start.day, last, minutes: start.minutes });
  });
  return placed;
}

/**
 * The events on [day], in the order they're drawn: those over the whole day
 * (no time, or begun on an earlier day) first, then by start time, then as
 * the plugin listed them.
 */
export function eventsOn(placed: readonly Placed[], day: Day): Placed[] {
  const allDay = (p: Placed) => p.minutes === null || p.first < day;
  return placed
    .filter((p) => p.first <= day && day <= p.last)
    .sort((a, b) => Number(allDay(b)) - Number(allDay(a)) || (allDay(a) ? 0 : (a.minutes ?? 0) - (b.minutes ?? 0)) || a.index - b.index);
}

/** A time of day as the reader's clock writes it (14:30 or 2:30 PM). */
export function timeLabel(minutes: number, locale?: string): string {
  return new Intl.DateTimeFormat(locale, { hour: "numeric", minute: "2-digit", timeZone: "UTC" }).format(new Date(minutes * 60_000));
}

/** Where the focused day goes for a key in the day grid, or null for a key it doesn't take. */
export function stepDay(day: Day, key: string, weekStart: number): Day | null {
  switch (key) {
    case "ArrowLeft":
      return day - 1;
    case "ArrowRight":
      return day + 1;
    case "ArrowUp":
      return day - 7;
    case "ArrowDown":
      return day + 7;
    case "Home":
      return startOfWeek(day, weekStart);
    case "End":
      return startOfWeek(day, weekStart) + 6;
    case "PageUp":
      return addMonths(day, -1);
    case "PageDown":
      return addMonths(day, 1);
    default:
      return null;
  }
}

/** A multi-day event drawn as one bar across a week row. */
export type Bar = {
  /** Its place in the plugin's events. */
  index: number;
  /** The first and last columns (0 to 6) it covers in the week. */
  from: number;
  to: number;
  /** Its line in the week's bar area, from 0. */
  lane: number;
  /** Whether it began before this week, or goes on after it. */
  before: boolean;
  after: boolean;
};

/** Whether [p] covers more than one day, and so is drawn as a bar. */
export const isMultiDay = (p: Placed): boolean => p.last > p.first;

/**
 * The bars of the multi-day events in [week] (seven days in order), each on
 * the first lane free across all its days: earlier starts first, then longer,
 * then as the plugin listed them, so a lane never holds two bars on one day.
 */
export function weekBars(placed: readonly Placed[], week: readonly Day[]): Bar[] {
  const first = week[0];
  const last = week[week.length - 1];
  const spans = placed
    .filter((p) => isMultiDay(p) && p.first <= last && p.last >= first)
    .map((p) => ({ p, from: Math.max(p.first, first) - first, to: Math.min(p.last, last) - first }))
    .sort((a, b) => a.from - b.from || b.to - b.from - (a.to - a.from) || a.p.index - b.p.index);
  // The last column each lane is taken to.
  const lanes: number[] = [];
  return spans.map(({ p, from, to }) => {
    let lane = lanes.findIndex((end) => end < from);
    if (lane === -1) lane = lanes.length;
    lanes[lane] = to;
    return { index: p.index, from, to, lane, before: p.first < first, after: p.last > last };
  });
}
