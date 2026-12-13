// What the usage-limit card and the session notices say, worked out from
// what the engine sent and nothing else, so it is tested without a store:
// the actions, the headline, and the reset time in the operator's words. What
// they ask of the engine is `usageNotices.ts`.
import type { ChatNoticeServer, McpSignInState, UsageLimit, ChatNotice } from "../../../engine/wire.ts";
import { l10n } from "../../l10n.ts";

const words = l10n.chatNotices;

/** Whether a sign-in is still running: the row shows progress, not an action. */
export const busy = (s: McpSignInState | undefined) => s?.phase === "asking" || s?.phase === "opening" || s?.phase === "waiting";

/** What to do, in one short line. */
export function toolsActions(n: ChatNotice): string[] {
  if (n.state === "absent") {
    if (n.source === "notFound") return [words.toolsRelayNotFound];
    return [n.configPath ? words.toolsRegisteredIn(n.configPath) : words.toolsNoServerReported];
  }
  if (n.state !== "failed") return [];
  const reported = n.reportedStatus ? words.toolsReportedAs(n.reportedStatus) : words.toolsReportedNotConnected;
  if (n.source === "bundledExe") return [words.toolsRegisteredDidNotStart(reported)];
  return [reported];
}

export const connectedOf = (s: ChatNoticeServer) => s.signIn?.phase === "connected";

/** `statusLine`: a row before any sign-in. */
export const statusLine = (s: ChatNoticeServer) => (s.needsAuth ? words.mcpRowNotSignedIn : words.mcpRowNotWorking);

/** Counting actions rather than rows whenever there is one to take. */
export function mcpHeadline(servers: ChatNoticeServer[]): string {
  const open = servers.filter((s) => !connectedOf(s));
  const actionable = open.filter((s) => s.needsAuth && s.managed);
  const elsewhere = open.filter((s) => s.needsAuth && !s.managed);
  const failed = servers.filter((s) => !s.needsAuth);
  if (actionable.length + elsewhere.length + failed.length === 0) return words.mcpAllSignedIn;
  if (actionable.length > 0) return words.mcpNeedSigningIn(actionable.length);
  if (failed.length === 0) return words.mcpNotSignedIn(elsewhere.length);
  if (elsewhere.length === 0) return words.mcpNotWorking(failed.length);
  return words.mcpUnavailable(elsewhere.length + failed.length);
}

/** The card has settled into its one quiet line. */
export const settled = (limit: UsageLimit | undefined) => limit?.phase === "resumed" || limit?.phase === "switched";

/** Whether a move of the thread to another account carries the stopped turn on. */
export const carriesOn = (limit: UsageLimit | undefined) => limit?.status === "reached" && (limit.phase === "open" || limit.phase === "waiting");

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

/** `4:12 PM`, or `Tue 4:12 PM` when it is not today. */
export function formatResetTime(at: number, now = Date.now()): string {
  const when = new Date(at);
  const today = new Date(now);
  const h12 = when.getHours() % 12 === 0 ? 12 : when.getHours() % 12;
  const time = `${h12}:${String(when.getMinutes()).padStart(2, "0")} ${when.getHours() < 12 ? "AM" : "PM"}`;
  const sameDay = when.getFullYear() === today.getFullYear() && when.getMonth() === today.getMonth() && when.getDate() === today.getDate();
  return sameDay ? time : `${DAYS[when.getDay()]} ${time}`;
}
