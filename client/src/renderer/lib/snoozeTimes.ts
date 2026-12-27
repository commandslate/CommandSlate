// When a snooze can end. Worked out on the wall clock where the operator is,
// so "tomorrow at 9:00" is 9:00 across a daylight saving change.
import { l10n } from "../l10n.ts";

/** The hour a snooze to another day ends. */
const MORNING = 9;
const LATER_HOURS = 3;
const QUARTER_MS = 15 * 60_000;
/** The engine takes no snooze longer than this. */
export const MAX_SNOOZE_DAYS = 366;

export type SnoozePreset = { id: "laterToday" | "tomorrow" | "nextWeek"; label: string; when: string; until: number };

const morning = (now: Date, days: number) => new Date(now.getFullYear(), now.getMonth(), now.getDate() + days, MORNING).getTime();

/** The times offered at [now]; no "later today" once three hours on is tomorrow. */
export function snoozePresets(now = new Date()): SnoozePreset[] {
  const later = Math.ceil((now.getTime() + LATER_HOURS * 3_600_000) / QUARTER_MS) * QUARTER_MS;
  // Monday; on a Sunday the one after, since tomorrow is already offered.
  const toMonday = (8 - now.getDay()) % 7 || 7;
  const words = l10n.shelf.presets;
  const time = (at: number) => new Date(at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  const [tomorrow, week] = [morning(now, 1), morning(now, toMonday === 1 ? 8 : toMonday)];
  return [
    ...(new Date(later).toDateString() === now.toDateString() ? [{ id: "laterToday" as const, label: words.laterToday, when: time(later), until: later }] : []),
    { id: "tomorrow", label: words.tomorrow, when: time(tomorrow), until: tomorrow },
    { id: "nextWeek", label: words.nextWeek, when: wakeTime(week, now), until: week },
  ];
}

/** "17:15" today, "tomorrow at 09:00", "Monday at 09:00" within the week, else "4 Jan at 09:00". */
export function wakeTime(until: number, now = new Date()): string {
  const at = new Date(until);
  const time = at.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  const inDays = (days: number) => new Date(now.getFullYear(), now.getMonth(), now.getDate() + days);
  if (at < inDays(1)) return time;
  if (at < inDays(2)) return l10n.shelf.tomorrowAt(time);
  if (at < inDays(7)) return l10n.shelf.dayAt(at.toLocaleDateString([], { weekday: "long" }), time);
  return l10n.shelf.dayAt(at.toLocaleDateString([], { day: "numeric", month: "short", ...(at.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }) }), time);
}

/** [at] as a `datetime-local` field holds it: the wall clock here, to the minute. */
export function fieldTime(at: number): string {
  const d = new Date(at);
  const two = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}T${two(d.getHours())}:${two(d.getMinutes())}`;
}
