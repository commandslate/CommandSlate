// The deck catalog's Timer: how long is left until its target, worded as a
// clock, and when its action fires. The action fires once per target, and
// only for a target the Timer was seen counting down to, so reopening a panel
// after the time has passed, or redrawing it, never sends the action again.

/** A target time in milliseconds since the epoch: an ISO 8601 string, or a number of milliseconds; null when it is neither. */
export function parseTarget(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value !== "string" || value.trim() === "") return null;
  const ms = Date.parse(value.trim());
  return Number.isFinite(ms) ? ms : null;
}

/** Milliseconds left until [target] at [now], never below zero. */
export const remainingMs = (target: number, now: number): number => Math.max(0, target - now);

const two = (n: number) => String(n).padStart(2, "0");

const YEAR_S = 365 * 86_400;

type Parts = { years: number; days: number; hours: number; minutes: number; seconds: number };

/** [ms] in whole units, counting seconds up so it is all zero only once the time has come; a year is 365 days. */
function partsOf(ms: number): Parts {
  const total = Math.ceil(Math.max(0, ms) / 1000);
  return {
    years: Math.floor(total / YEAR_S),
    days: Math.floor((total % YEAR_S) / 86_400),
    hours: Math.floor((total % 86_400) / 3600),
    minutes: Math.floor((total % 3600) / 60),
    seconds: total % 60,
  };
}

export type ShortUnits = Record<"years" | "days" | "hours", (n: number) => string>;
export type SpokenUnits = Record<keyof Parts, (n: number) => string> & { join: (parts: string[]) => string };

/**
 * [ms] as the Timer shows it: `m:ss` or `h:mm:ss` under a day, then only the
 * two largest units, a zero second one left out (`3d 4h`, `72y 1d`, `2y`).
 */
export function formatRemaining(ms: number, units: ShortUnits): string {
  const p = partsOf(ms);
  if (p.years > 0) return p.days > 0 ? `${units.years(p.years)} ${units.days(p.days)}` : units.years(p.years);
  if (p.days > 0) return p.hours > 0 ? `${units.days(p.days)} ${units.hours(p.hours)}` : units.days(p.days);
  if (p.hours > 0) return `${p.hours}:${two(p.minutes)}:${two(p.seconds)}`;
  return `${p.minutes}:${two(p.seconds)}`;
}

/** [ms] in full for a screen reader, every non-zero unit: "72 years, 1 day, 3 hours, 4 seconds". */
export function speakRemaining(ms: number, units: SpokenUnits): string {
  const p = partsOf(ms);
  const keys = ["years", "days", "hours", "minutes", "seconds"] as const;
  const said = keys.filter((k) => p[k] > 0).map((k) => units[k](p[k]));
  return units.join(said.length > 0 ? said : [units.seconds(0)]);
}

/** Milliseconds until the shown clock changes: the next whole second of [ms] left, so ticks never drift. */
export const nextTickMs = (ms: number): number => (ms <= 0 ? 0 : ms % 1000 || 1000);

/**
 * Whether a Timer's action fires on a tick: `tick(target, now)` is true once,
 * on the first tick at or past a target that an earlier tick saw still ahead.
 * A new target is watched afresh; one already past when first seen never fires.
 */
export function doneLatch() {
  let watched: number | null = null;
  let armed = false;
  return {
    tick(target: number | null, now: number): boolean {
      if (target !== watched) {
        watched = target;
        armed = target !== null && now < target;
        return false;
      }
      if (!armed || target === null || now < target) return false;
      armed = false;
      return true;
    },
  };
}
