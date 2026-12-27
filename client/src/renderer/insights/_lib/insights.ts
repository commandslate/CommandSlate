// Insights' figures, from the engine's `insights` reply (ins1): each thread
// is a task, and a range of days keeps only the turns inside it. A cost no
// turn reported stays unknown, so an average divides by the tasks that did.
import { useCallback, useEffect, useState } from "react";

import type { InsightsThread, InsightsUsage } from "../../../engine/wire.ts";
import { ask, useStore } from "../../store.ts";

export type { InsightsThread, InsightsUsage };

/** A task as Insights holds it: the engine's, and the project it was read from. */
export type SpaceThread = InsightsThread & { /** Its project's dir and name, when more than one is read. */ spaceDir?: string; space?: string };
/** Every project at once, where a project's dir would stand. */
export const ALL_SPACES = "all";

export type Range = "7" | "30" | "90" | "all";

export const RANGES: Range[] = ["7", "30", "90", "all"];

/** How a task ended: merged, still open, or closed without merging. */
export type Outcome = "merged" | "open" | "dropped";

/** What one task used inside the range. */
export type Task = {
  /** Its project's name, when the tasks come from more than one. */
  space?: string;
  id: string;
  title: string;
  provider: string;
  closed: boolean;
  outcome?: string;
  ended: Outcome;
  lastAt?: number;
  turns: number;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  tokens: number;
  cost?: number;
};

export type Day = { day: string; cost: number; tokens: number; costed: boolean };

export type ModelShare = { model: string; cost: number; tokens: number; turns: number; costedTurns: number; costed: boolean };

/** What one harness's turns used: the tokens by kind, and the cost where it gave one. */
export type ProviderShare = { provider: string; turns: number; input: number; output: number; cacheRead: number; cacheWrite: number; tokens: number; cost: number; costed: boolean };

/** What the tasks that ended one way used between them. */
export type Slice = { tasks: number; cost: number; tokens: number; /** Tasks that reported a cost, which an average cost is over. */ costed: number };

/** The turns that came at one depth of their task: the first five, 6 to 15, 16 to 30, the rest. */
export type Band = { turns: number; costedTurns: number; cost: number; tokens: number };

export type Summary = {
  tasks: Task[];
  days: Day[];
  models: ModelShare[];
  /** By the harness that took the turns, the most tokens first. */
  providers: ProviderShare[];
  outcomes: Record<Outcome, Slice>;
  /** By depth, shallowest first; null from an engine that does not band its turns. */
  bands: Band[] | null;
  turns: number;
  tokens: number;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  cost: number;
  /** Tasks that reported a cost, which the average cost is over. */
  costedTasks: number;
  /** The same number of days just before the range; null for all time, or when the history starts inside them. */
  previous: { cost: number; tokens: number } | null;
};

const tokensOf = (u: Pick<InsightsUsage, "inputTokens" | "outputTokens" | "cacheReadTokens" | "cacheWriteTokens">) =>
  u.inputTokens + u.outputTokens + u.cacheReadTokens + u.cacheWriteTokens;

/** A local YYYY-MM-DD, as the engine names a day. */
export function dayKey(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

const daysBefore = (today: Date, n: number) => dayKey(new Date(today.getFullYear(), today.getMonth(), today.getDate() - n));

/** The first day [range] keeps, counting today ("1" is today alone); null keeps them all. */
function firstDay(range: Range | "1", today: Date): string | null {
  return range === "all" ? null : daysBefore(today, Number(range) - 1);
}

const endedAs = (t: InsightsThread): Outcome => (t.outcome === "merged" ? "merged" : t.closed ? "dropped" : "open");

export function summarise(threads: SpaceThread[], range: Range | "1", today = new Date()): Summary {
  const from = firstDay(range, today);
  const byDay = new Map<string, Day>();
  const byModel = new Map<string, ModelShare>();
  const byProvider = new Map<string, ProviderShare>();
  const slice = (): Slice => ({ tasks: 0, cost: 0, tokens: 0, costed: 0 });
  const outcomes: Record<Outcome, Slice> = { merged: slice(), open: slice(), dropped: slice() };
  const bands: Band[] = [0, 1, 2, 3].map(() => ({ turns: 0, costedTurns: 0, cost: 0, tokens: 0 }));
  let banded = false;
  const tasks: Task[] = [];
  for (const t of threads) {
    const rows = from === null ? t.days : t.days.filter((d) => d.day !== undefined && d.day >= from);
    if (rows.length === 0) continue;
    const task: Task = { space: t.space, id: t.id, title: t.title, provider: t.provider, closed: t.closed, outcome: t.outcome, ended: endedAs(t), lastAt: t.lastAt, turns: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, tokens: 0 };
    for (const r of rows) {
      task.turns += r.turns;
      task.input += r.inputTokens;
      task.output += r.outputTokens;
      task.cacheRead += r.cacheReadTokens;
      task.cacheWrite += r.cacheWriteTokens;
      const tokens = tokensOf(r);
      task.tokens += tokens;
      if (r.costUsd !== null) task.cost = (task.cost ?? 0) + r.costUsd;
      const day = byDay.get(r.day!) ?? { day: r.day!, cost: 0, tokens: 0, costed: false };
      day.tokens += tokens;
      if (r.costUsd !== null) (day.cost += r.costUsd), (day.costed = true);
      byDay.set(day.day, day);
      const name = r.model ?? t.provider;
      const model = byModel.get(name) ?? { model: name, cost: 0, tokens: 0, turns: 0, costedTurns: 0, costed: false };
      model.tokens += tokens;
      model.turns += r.turns;
      model.costedTurns += r.costedTurns;
      if (r.costUsd !== null) (model.cost += r.costUsd), (model.costed = true);
      byModel.set(name, model);
      // The turn's own harness, or the thread's from an engine that does not say.
      const harness = r.provider ?? t.provider;
      const provider = byProvider.get(harness) ?? { provider: harness, turns: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, tokens: 0, cost: 0, costed: false };
      provider.turns += r.turns;
      provider.input += r.inputTokens;
      provider.output += r.outputTokens;
      provider.cacheRead += r.cacheReadTokens;
      provider.cacheWrite += r.cacheWriteTokens;
      provider.tokens += tokens;
      if (r.costUsd !== null) (provider.cost += r.costUsd), (provider.costed = true);
      byProvider.set(harness, provider);
      const band = r.depth === undefined ? undefined : bands[Math.min(Math.max(r.depth, 0), bands.length - 1)];
      if (band) {
        banded = true;
        band.turns += r.turns;
        band.costedTurns += r.costedTurns;
        band.cost += r.costUsd ?? 0;
        band.tokens += tokens;
      }
    }
    const ended = outcomes[task.ended];
    ended.tasks += 1;
    ended.cost += task.cost ?? 0;
    ended.tokens += task.tokens;
    if (task.cost !== undefined) ended.costed += 1;
    tasks.push(task);
  }
  // The days before stand against the range only when the history reaches
  // back over all of them; a first week of use is not a rise on nothing.
  const earlier = from === null ? null : daysBefore(today, Number(range) * 2 - 1);
  const reaches = earlier !== null && threads.some((t) => t.days.some((d) => d.day !== undefined && d.day <= earlier));
  const sum = (f: (t: Task) => number) => tasks.reduce((a, t) => a + f(t), 0);
  return {
    tasks,
    days: fillDays(byDay, from, today),
    models: [...byModel.values()].sort((a, b) => b.cost - a.cost || b.tokens - a.tokens),
    providers: [...byProvider.values()].sort((a, b) => b.tokens - a.tokens),
    outcomes,
    bands: banded ? bands : null,
    turns: sum((t) => t.turns),
    tokens: sum((t) => t.tokens),
    input: sum((t) => t.input),
    output: sum((t) => t.output),
    cacheRead: sum((t) => t.cacheRead),
    cacheWrite: sum((t) => t.cacheWrite),
    cost: sum((t) => t.cost ?? 0),
    costedTasks: tasks.filter((t) => t.cost !== undefined).length,
    previous: reaches ? between(threads, earlier!, from!) : null,
  };
}

/** What was used from [first] up to, not counting, [end]. */
function between(threads: InsightsThread[], first: string, end: string): { cost: number; tokens: number } {
  const out = { cost: 0, tokens: 0 };
  for (const t of threads) {
    for (const r of t.days) {
      if (r.day === undefined || r.day < first || r.day >= end) continue;
      out.cost += r.costUsd ?? 0;
      out.tokens += tokensOf(r);
    }
  }
  return out;
}

/** This calendar month's spend so far, and where it ends at the same daily rate. */
/** The account a day's row ran on; "" where the engine noted none. */
export const accountOf = (row: InsightsUsage): string => row.account ?? "";

/** [threads] with only the turns that ran on [account]; a task with none of them is left out. */
export function onAccount(threads: SpaceThread[], account: string): SpaceThread[] {
  return threads.flatMap((t) => {
    const days = t.days.filter((d) => accountOf(d) === account);
    return days.length > 0 ? [{ ...t, days }] : [];
  });
}

/** What one project or account used inside a range. */
export type GroupShare = { key: string; turns: number; tokens: number; cost: number; costed: boolean };

/** The range's turns summed by [by], the most used first. */
export function grouped(threads: SpaceThread[], range: Range, by: (thread: SpaceThread, row: InsightsUsage) => string, today = new Date()): GroupShare[] {
  const from = firstDay(range, today);
  const groups = new Map<string, GroupShare>();
  for (const t of threads) {
    for (const r of t.days) {
      if (from !== null && !(r.day !== undefined && r.day >= from)) continue;
      const key = by(t, r);
      const g = groups.get(key) ?? { key, turns: 0, tokens: 0, cost: 0, costed: false };
      g.turns += r.turns;
      g.tokens += tokensOf(r);
      if (r.costUsd !== null) (g.cost += r.costUsd), (g.costed = true);
      groups.set(key, g);
    }
  }
  return [...groups.values()].sort((a, b) => b.cost - a.cost || b.tokens - a.tokens);
}

export function monthPace(threads: InsightsThread[], today = new Date()): { cost: number; tokens: number; day: number; length: number; scale: number } {
  const first = dayKey(new Date(today.getFullYear(), today.getMonth(), 1));
  const next = dayKey(new Date(today.getFullYear(), today.getMonth() + 1, 1));
  const length = new Date(today.getFullYear(), today.getMonth() + 1, 0).getDate();
  // `scale` takes the month so far to its end at the same daily rate.
  return { ...between(threads, first, next), day: today.getDate(), length, scale: length / today.getDate() };
}

/** The share of what the agents read that came from cache, or null when they read nothing. */
export function cacheShare(s: Pick<Summary, "input" | "cacheRead" | "cacheWrite">): number | null {
  const read = s.input + s.cacheRead + s.cacheWrite;
  return read > 0 ? s.cacheRead / read : null;
}

/** Every day from the range's first (or the first with a turn) to today, a quiet one as a zero bar. */
function fillDays(byDay: Map<string, Day>, from: string | null, today: Date): Day[] {
  const known = [...byDay.keys()].sort();
  const start = from ?? known[0];
  if (start === undefined) return [];
  const [y, m, d] = start.split("-").map(Number) as [number, number, number];
  const out: Day[] = [];
  const end = dayKey(today);
  for (let at = new Date(y, m - 1, d); dayKey(at) <= end && out.length < 400; at.setDate(at.getDate() + 1)) {
    const key = dayKey(at);
    out.push(byDay.get(key) ?? { day: key, cost: 0, tokens: 0, costed: false });
  }
  return out;
}

const POLL_SECONDS = 30;

/** The workspace's insights, read when the page opens and every half minute while it shows. */
export function useInsights(scope?: string): { threads: SpaceThread[] | null; error: string | null; supported: boolean; loading: boolean; refresh: () => void } {
  const supported = useStore((s) => s.status?.state === "ready" && s.status.capabilities?.includes("ins1") === true);
  const own = useStore((s) => s.workspaceDir);
  const workspaces = useStore((s) => s.workspaces);
  // The dirs read, as one string so a new list of the same projects reads nothing again.
  // Dir to name, as "dir\tname" lines, so the read below needs no list that changes each render.
  const named = workspaces.map((w) => `${w.workspaceDir}\t${w.label}`).join("\n");
  // With no list of projects yet, all of them is the one in front.
  const dirs = scope === ALL_SPACES && workspaces.length > 0 ? workspaces.map((w) => w.workspaceDir).join("\n") : scope === undefined || scope === ALL_SPACES ? (own ?? "") : scope;
  const [threads, setThreads] = useState<SpaceThread[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const read = useCallback(async () => {
    if (!supported || !dirs) return;
    setLoading(true);
    try {
      const names = new Map(named.split("\n").map((line): [string, string] => [line.split("\t")[0] ?? "", line.split("\t")[1] ?? ""]));
      // A project whose store cannot be read leaves the others standing; all of them failing is the error.
      const read = await Promise.allSettled(dirs.split("\n").map(async (workspaceDir) => (await ask({ type: "insights", workspaceDir }, "insights")).threads.map((t): SpaceThread => ({ ...t, spaceDir: workspaceDir, space: names.get(workspaceDir) }))));
      const got = read.flatMap((r) => (r.status === "fulfilled" ? [r.value] : []));
      if (got.length === 0) throw read[0]?.status === "rejected" ? read[0].reason : new Error("");
      setThreads(got.flat().sort((a, b) => (b.lastAt ?? 0) - (a.lastAt ?? 0)));
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }, [supported, dirs, named]);
  useEffect(() => {
    setThreads(null);
    void read();
    const timer = window.setInterval(() => {
      if (!document.hidden) void read();
    }, POLL_SECONDS * 1000);
    return () => window.clearInterval(timer);
  }, [read]);
  return { threads, error, supported, loading, refresh: () => void read() };
}
