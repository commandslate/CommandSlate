// When to ask for a GitHub star. The counters live in the `starPrompt`
// setting (written by the store), so they survive restarts.

export const THREADS_NEEDED = 5;
export const DAYS_NEEDED = 3;
const ASK_AGAIN_MS = 45 * 24 * 3600_000;

export type StarPromptState = {
  threads: number;
  /** The newest distinct days the app was opened on, as local YYYY-MM-DD; three are enough to decide. */
  days: string[];
  /** When the card was last answered or shown, in ms; 0 is never. */
  askedAt: number;
  outcome: "starred" | "never" | null;
};

/** [raw] as a state; whatever is missing or malformed reads as not yet started. */
export function starPromptOf(raw: unknown): StarPromptState {
  const o = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  return {
    threads: typeof o.threads === "number" && o.threads > 0 ? Math.floor(o.threads) : 0,
    days: Array.isArray(o.days) ? o.days.filter((d): d is string => typeof d === "string").slice(0, DAYS_NEEDED) : [],
    askedAt: typeof o.askedAt === "number" ? o.askedAt : 0,
    outcome: o.outcome === "starred" || o.outcome === "never" ? o.outcome : null,
  };
}

/**
 * Whether the counters say to ask now; the screen being quiet is the card's to check.
 * With [gh] signed in a star is one click, so the first thread is enough.
 */
export function starDue(s: StarPromptState, now: number, gh = false): boolean {
  if (s.outcome) return false;
  if (gh ? s.threads < 1 : s.threads < THREADS_NEEDED || s.days.length < DAYS_NEEDED) return false;
  return s.askedAt === 0 || now - s.askedAt >= ASK_AGAIN_MS;
}

/** [days] with [now]'s local day first, once. */
export function withDay(days: string[], now: Date): string[] {
  const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
  return days.includes(today) ? days : [today, ...days].slice(0, DAYS_NEEDED);
}
