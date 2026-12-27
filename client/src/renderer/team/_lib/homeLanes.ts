// A teammate's Home lanes, from what the engine's teammateHome gives and
// what its chat waits on: Needs you, In progress, Planned and Closed.
import type { Automation, AutomationRun, Teammate, TeammateChatReply, TeammateHomeReply } from "../../../engine/wire.ts";
import { l10n } from "../../l10n.ts";
import { ago } from "../../lib/ago.ts";
import type { HomeItem, HomeLanes } from "../_components/TeammateHome.tsx";

const MINUTE = 60_000;

/** How long ago [ms] was at [now], in a list's short form. */
const since = (ms: number, now: number): string => ago(new Date(ms).toISOString(), now);

/** How long until [ms] at [now]. */
export function until(ms: number, now: number): string {
  const minutes = Math.floor((ms - now) / MINUTE);
  if (minutes < 1) return l10n.home.soon;
  if (minutes < 60) return l10n.home.inMinutes(minutes);
  const hours = Math.round(minutes / 60);
  return hours < 48 ? l10n.home.inHours(hours) : l10n.home.inDays(Math.round(hours / 24));
}

const text = (v: unknown): string => (typeof v === "string" ? v.trim() : "");

/** [when] in words: its schedule, or the event it waits on. */
export function whenWords(when: Record<string, unknown>): string {
  const on = text(when.on);
  if (on === "file.changed" && text(when.path)) return l10n.home.fileChanged(text(when.path));
  if (on === "bot.trigger" && text(when.source)) return l10n.home.modAsks(text(when.source));
  if (on) return l10n.home.events[on] ?? on;
  if (text(when.cron)) return l10n.home.cron(text(when.cron));
  const every = text(when.every);
  const at = text(when.at) || (every === "hourly" ? ":00" : "09:00");
  if (every === "hourly") return l10n.home.hourly(at.split(":").pop()?.padStart(2, "0") ?? "00");
  if (every === "daily") return l10n.home.daily(at);
  if (every === "weekdays") return l10n.home.weekdays(at);
  if (every === "weekly") {
    const day = (text(when.day) || "mon").toLowerCase().slice(0, 3);
    return l10n.home.weekly(l10n.home.days[day] ?? day, at);
  }
  return every;
}

/** A run's outcome in a line. */
function outcome(run: AutomationRun): string {
  if (run.status === "failed") return l10n.home.failed(run.result ?? "");
  return run.result?.trim() || l10n.home.noResult;
}

function automationItem(a: Automation, now: number): HomeItem {
  const when = a.when as Record<string, unknown>;
  const scheduled = !text(when.on);
  return {
    id: a.id,
    kind: "automation",
    title: a.name,
    detail: whenWords(when),
    when: a.paused ? undefined : a.nextMs !== undefined ? until(a.nextMs, now) : scheduled ? undefined : l10n.home.onEvent,
    paused: a.paused ?? false,
  };
}

/**
 * The lanes of [mate]'s Home: what waits on the operator (its chat's tool
 * approvals, its standing proposal or question, threads it started that are
 * blocked, refused triggers), what runs (its threads at work and automation
 * runs in flight), its automations by when they run next, and what is done.
 * [working] says whether a thread is on a turn; one that has ended its turn
 * and waits on no one is closed, and a new turn brings it back.
 */
export function homeLanes(home: TeammateHomeReply | null, mate: Teammate | undefined, chat: TeammateChatReply | null, now: number, working?: (threadId: string) => boolean): HomeLanes {
  const lanes: HomeLanes = { needsYou: [], inProgress: [], planned: [], closed: [] };
  for (const a of chat?.approvals ?? []) {
    lanes.needsYou.push({ id: `approval:${a.requestId}`, kind: "approval", title: l10n.home.approvalTitle(a.tool), detail: a.reason });
  }
  if (chat?.proposal && chat.proposal.status === "proposed") {
    const p = chat.proposal;
    lanes.needsYou.push({ id: `proposal:${p.id}`, kind: "thread", title: p.title, detail: [p.repo, p.branch].filter(Boolean).join(" · ") || undefined });
  } else if (mate?.state === "needsYou" && mate.caption) {
    lanes.needsYou.push({ id: "question", kind: "question", title: mate.caption });
  }
  for (const r of home?.refused ?? []) {
    lanes.needsYou.push({ id: `refused:${r.id}`, kind: "refused", title: l10n.home.refusedTitle(r.source), detail: r.text || l10n.home.refusedFrom(r.source), source: r.source, when: since(r.atMs, now) });
  }
  for (const t of home?.threads ?? []) {
    const item: HomeItem = { id: `thread:${t.threadId}`, kind: "threadRunning", title: t.title };
    if (t.status === "blocked") lanes.needsYou.push({ ...item, detail: t.note || l10n.home.threadBlocked, state: "waiting" });
    else if (t.status === "finished") lanes.closed.push({ ...item, state: "done" });
    else if (working && !working(t.threadId)) lanes.closed.push({ ...item, detail: l10n.home.threadIdle, state: "done" });
    else lanes.inProgress.push({ ...item, detail: l10n.home.threadWorking, state: "working" });
  }
  for (const run of home?.runs ?? []) {
    const item: HomeItem = { id: `run:${run.id}`, kind: "run", title: run.name, caughtUp: run.late ?? false, whenTitle: l10n.home.ranAt(new Date(run.startedMs).toLocaleString(), run.trigger) };
    if (run.status === "running") lanes.inProgress.push({ ...item, id: `running:${run.id}`, detail: l10n.home.runningSince(since(run.startedMs, now)), state: "working" });
    else lanes.closed.push({ ...item, detail: outcome(run), when: since(run.endedMs ?? run.startedMs, now), state: run.status === "failed" ? "error" : "done" });
  }
  const automations = [...(home?.automations ?? [])].sort((a, b) => Number(a.paused ?? false) - Number(b.paused ?? false) || (a.nextMs ?? Infinity) - (b.nextMs ?? Infinity));
  lanes.planned = automations.map((a) => automationItem(a, now));
  return lanes;
}
