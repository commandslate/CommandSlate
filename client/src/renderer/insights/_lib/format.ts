// Insights' numbers as people read them.
import { l10n } from "../../l10n.ts";

const usd = new Intl.NumberFormat(undefined, { style: "currency", currency: "USD", currencyDisplay: "narrowSymbol" });
const usdWhole = new Intl.NumberFormat(undefined, { style: "currency", currency: "USD", currencyDisplay: "narrowSymbol", maximumFractionDigits: 0 });
const count = new Intl.NumberFormat();
const percent = new Intl.NumberFormat(undefined, { style: "percent", maximumFractionDigits: 0 });

/** "$4.27", "$1,204", and "<$0.01" for a fraction of a cent. */
export function money(value: number): string {
  if (value > 0 && value < 0.01) return l10n.usageUnderCost(usd.format(0.01));
  return value >= 1000 ? usdWhole.format(value) : usd.format(value);
}

/** "950", "20.3k", "36.3M": the terminal's way of saying a token count, past millions. */
export function tokens(n: number): string {
  // The bounds sit where rounding would tip a figure into the next unit: never "1000k" or "100.0k".
  const step = (v: number, unit: string) => `${v >= 99.95 ? Math.round(v) : v.toFixed(1)}${unit}`;
  if (n < 999.5) return String(Math.round(n));
  if (n < 999_500) return step(n / 1000, "k");
  if (n < 999_500_000) return step(n / 1_000_000, "M");
  return step(n / 1_000_000_000, "B");
}

export const whole = (n: number) => count.format(Math.round(n));

/** "3.2×", and "12×" once the decimal says nothing. */
export const ratio = (n: number) => `${n >= 10 ? Math.round(n) : n.toFixed(1)}×`;

export const share =(part: number, of: number) => percent.format(of > 0 ? part / of : 0);

/** "Mon 24 Nov" for a YYYY-MM-DD local day. */
export function dayLabel(day: string, withWeekday = true): string {
  const [y, m, d] = day.split("-").map(Number) as [number, number, number];
  return new Date(y, m - 1, d).toLocaleDateString(undefined, withWeekday ? { weekday: "short", day: "numeric", month: "short" } : { day: "numeric", month: "short" });
}
