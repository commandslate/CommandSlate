/** How long ago [iso] was, in the phone's own language and shortest form ("5 min ago"); empty for no time. */
export function ago(iso: string, now: number): string {
  const seconds = Math.round((Date.parse(iso) - now) / 1000);
  if (!Number.isFinite(seconds)) return "";
  const said = new Intl.RelativeTimeFormat(undefined, { style: "narrow", numeric: "auto" });
  const past = -seconds;
  if (past < 60) return said.format(0, "second");
  if (past < 3600) return said.format(-Math.floor(past / 60), "minute");
  if (past < 86_400) return said.format(-Math.floor(past / 3600), "hour");
  if (past < 7 * 86_400) return said.format(-Math.floor(past / 86_400), "day");
  return said.format(-Math.floor(past / (7 * 86_400)), "week");
}
