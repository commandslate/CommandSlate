import { l10n } from "../l10n.ts";

/** How long ago [iso] was at [now], in a list's short form. */
export function ago(iso: string, now: number): string {
  const minutes = Math.floor((now - Date.parse(iso)) / 60000);
  if (!(minutes >= 1)) return l10n.issuesAgoNow;
  if (minutes < 60) return l10n.issuesAgoMinutes(minutes);
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return l10n.issuesAgoHours(hours);
  const days = Math.floor(hours / 24);
  return days < 7 ? l10n.issuesAgoDays(days) : l10n.issuesAgoWeeks(Math.floor(days / 7));
}
