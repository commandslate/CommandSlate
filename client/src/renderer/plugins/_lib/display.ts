// The Display group's pure parts: an Avatar's initials and colour, and the
// rows a KeyValue list or a Timeline draws from data a plugin bound, which
// may be anything by the time it is drawn.

/** Up to two initials for [name]: the first letters of its first and last words, upper-cased. */
export function initials(name: string): string {
  const words = name.trim().split(/[\s._@-]+/u).filter(Boolean);
  if (words.length === 0) return "";
  const first = (w: string) => Array.from(w)[0] ?? "";
  const letters = words.length === 1 ? first(words[0]!) : first(words[0]!) + first(words.at(-1)!);
  return letters.toLocaleUpperCase();
}

/** Which of the eight chart hues (1 to 8) [name] is drawn in: the same name always gets the same one. */
export function avatarHue(name: string): number {
  let hash = 0;
  for (const ch of name.trim().toLowerCase()) hash = (hash * 31 + ch.codePointAt(0)!) >>> 0;
  return (hash % 8) + 1;
}

const scalar = (v: unknown): string | null =>
  typeof v === "string" ? v : typeof v === "number" && Number.isFinite(v) ? String(v) : typeof v === "boolean" ? String(v) : null;

export type KeyValueRow = { label: string; value: string };

/**
 * The rows of a KeyValue list: each item with a text label and a text, number
 * or true/false value, true and false written as [words] give them ("Yes",
 * "No"); anything else is skipped.
 */
export function keyValueRows(items: unknown, words: { yes: string; no: string }): KeyValueRow[] {
  if (!Array.isArray(items)) return [];
  const rows: KeyValueRow[] = [];
  for (const item of items) {
    if (item === null || typeof item !== "object") continue;
    const { label, value } = item as Record<string, unknown>;
    const shown = value === null || value === undefined ? "" : typeof value === "boolean" ? (value ? words.yes : words.no) : scalar(value);
    if (typeof label !== "string" || shown === null) continue;
    rows.push({ label, value: shown });
  }
  return rows;
}

export const TIMELINE_TONES = ["neutral", "info", "success", "warning", "danger"] as const;
export type TimelineTone = (typeof TIMELINE_TONES)[number];
export type TimelineRow = { title: string; time: string; dateTime: string | null; body: string; tone: TimelineTone };

/** A full ISO 8601 date and time, which a Timeline writes in the operator's own locale. */
const ISO_DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/;

/** [time] as a Timeline writes it, with the machine-readable form for `<time dateTime>` when it is an ISO date-time. */
export function timelineTime(time: unknown, locale?: string): { time: string; dateTime: string | null } {
  const text = scalar(time) ?? "";
  if (!ISO_DATE_TIME.test(text)) return { time: text, dateTime: null };
  const ms = Date.parse(text);
  if (!Number.isFinite(ms)) return { time: text, dateTime: null };
  const shown = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }).format(ms);
  return { time: shown, dateTime: text };
}

/** The entries of a Timeline: each item with a text title, and optionally a time, body and tone; anything else is skipped. */
export function timelineRows(items: unknown, locale?: string): TimelineRow[] {
  if (!Array.isArray(items)) return [];
  const rows: TimelineRow[] = [];
  for (const item of items) {
    if (item === null || typeof item !== "object") continue;
    const { title, time, body, tone } = item as Record<string, unknown>;
    if (typeof title !== "string") continue;
    rows.push({
      title,
      ...timelineTime(time, locale),
      body: scalar(body) ?? "",
      tone: TIMELINE_TONES.includes(tone as TimelineTone) ? (tone as TimelineTone) : "neutral",
    });
  }
  return rows;
}
