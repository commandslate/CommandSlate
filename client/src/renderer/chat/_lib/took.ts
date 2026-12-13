import { duration } from "../../lib/time.ts";

/** "420ms", "3.2s", then "1m 04s": a step's own time, finer than a turn's. */
export function formatTook(millis: number): string {
  if (millis < 1000) return `${Math.round(millis)}ms`;
  if (millis < 10_000) return `${(millis / 1000).toFixed(1)}s`;
  return duration(millis);
}

/** "20.3k", "950": the terminal's own way of saying a token count. */
export function compactTokens(n: number): string {
  if (n < 1000) return String(n);
  const k = n / 1000;
  return `${k >= 100 ? Math.round(k) : k.toFixed(1)}k`;
}
