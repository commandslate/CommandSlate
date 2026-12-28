// Each signed-in harness's plan usage, read from the engine once a minute
// while the window shows. The engine keeps each figure for a while, so the
// ask is cheap; `refresh` reads them all again.
import { useCallback, useEffect, useRef, useState } from "react";

import type { HarnessUsage, UsageWindow } from "../../engine/wire.ts";
import { onAccountsRevision } from "../accounts/accounts.ts";
import { l10n } from "../l10n.ts";
import { ask, useStore } from "../store.ts";

const POLL_SECONDS = 60;

export type { HarnessUsage, UsageWindow };

export function useHarnessUsage(): { harnesses: HarnessUsage[]; refresh: () => void } {
  const ready = useStore((s) => s.status?.state === "ready" && s.status.capabilities?.includes("usage1") === true);
  // Each figure is the account this workspace resolves to, so a switch of workspace reads again.
  const workspaceDir = useStore((s) => s.workspaceDir) ?? undefined;
  const [harnesses, setHarnesses] = useState<HarnessUsage[]>([]);
  const asking = useRef(workspaceDir);
  asking.current = workspaceDir;
  const read = useCallback(
    async (refresh: boolean) => {
      if (!ready) return;
      try {
        const reply = await ask({ type: "harnessUsage", refresh, workspaceDir }, "harnessUsage");
        // A reply about the workspace left behind is not this one's.
        if (asking.current === workspaceDir) setHarnesses(reply.harnesses);
      } catch {
        // The figures read last stay up: a missed read is not news.
      }
    },
    [ready, workspaceDir],
  );
  useEffect(() => {
    if (!ready) return setHarnesses([]);
    let timer: number | undefined;
    const start = () => {
      if (timer !== undefined || document.hidden) return;
      void read(false);
      timer = window.setInterval(() => void read(false), POLL_SECONDS * 1000);
    };
    const stop = () => {
      window.clearInterval(timer);
      timer = undefined;
    };
    const visibility = () => (document.hidden ? stop() : start());
    document.addEventListener("visibilitychange", visibility);
    start();
    return () => {
      stop();
      document.removeEventListener("visibilitychange", visibility);
    };
  }, [ready, read]);
  // An account switched or pinned moves the hub on: read again, for the account in use now.
  useEffect(() => {
    let last: number | undefined;
    return onAccountsRevision((revision) => {
      if (last !== undefined && revision !== last) void read(false);
      last = revision;
    });
  }, [read]);
  return { harnesses, refresh: () => void read(true) };
}

/** How full a bar is, and how worrying: calm under 60%, a warning under 85%. */
export function level(percent: number): "calm" | "near" | "full" {
  return percent < 60 ? "calm" : percent < 85 ? "near" : "full";
}

const percentText = (value: number): string => (Number.isInteger(value) ? `${value}%` : `${value.toFixed(1)}%`);

const two = (n: number) => String(n).padStart(2, "0");
const sameDay = (a: Date, b: Date) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
const day = (at: Date) => at.toLocaleDateString(undefined, { month: "short", day: "numeric" });

/** A reset time as a person reads it: today's by the clock, else its day too. */
export function when(ms: number): string {
  const at = new Date(ms);
  const time = `${two(at.getHours())}:${two(at.getMinutes())}`;
  return sameDay(at, new Date()) ? l10n.usageTodayAt(time) : l10n.usageDayAt(day(at), time);
}

/** A window named by its length, where the harness gave it no name. */
function windowName(minutes: number | undefined): string {
  if (minutes === undefined) return l10n.usageItsWindow;
  if (minutes % 10080 === 0) return l10n.usageWindowWeeks(minutes / 10080);
  if (minutes % 1440 === 0) return l10n.usageWindowDays(minutes / 1440);
  if (minutes % 60 === 0) return l10n.usageWindowHours(minutes / 60);
  return l10n.usageWindowMinutes(minutes);
}

export type MeterFacts = { label: string; value: string; percent?: number; caption?: string };

const resets = (at: { resetsAtMs?: number; resetText?: string }): string | undefined =>
  at.resetsAtMs !== undefined ? l10n.usageResets(when(at.resetsAtMs)) : at.resetText !== undefined ? l10n.usageResets(at.resetText) : undefined;

/** One meter per window the harness reported; no figure is an empty meter and the reason. */
export function meters(usage: HarnessUsage): MeterFacts[] {
  if (!usage.known || usage.percent === undefined) {
    const why = usage.unknown
      ? l10n.usageUnknown[usage.unknown](usage.loggedAtMs === undefined ? "?" : day(new Date(usage.loggedAtMs)))
      : usage.provider === "antigravity"
        ? l10n.usageUnknown.antigravityNoFigure()
        : l10n.usageNothingRead;
    return [{ label: l10n.usageNoData, value: "–", caption: why }];
  }
  if (usage.windows.length > 0) {
    // Claude Code and Antigravity name their windows; Codex's are known by their length.
    const named = usage.provider === "claude" || usage.provider === "antigravity" || usage.provider === "muse";
    return usage.windows.map((w) => ({ label: named ? w.label : capital(windowName(w.windowMinutes)), value: percentText(w.percent), percent: w.percent, caption: resets(w) }));
  }
  return [{ label: usage.windowLabel ?? capital(windowName(usage.windowMinutes)), value: percentText(usage.percent), percent: usage.percent, caption: resets(usage) }];
}

const capital = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);

/** The harness's own note on the figure, or where Grok's was read from. */
export function caveat(usage: HarnessUsage): string | undefined {
  if (usage.caveat) return usage.caveat;
  return usage.known && usage.loggedAtMs !== undefined ? l10n.usageGrokLogged(day(new Date(usage.loggedAtMs))) : undefined;
}

export function updated(readAtMs: number): string {
  const minutes = Math.floor((Date.now() - readAtMs) / 60_000);
  if (minutes < 1) return l10n.usageUpdatedJustNow;
  if (minutes < 60) return l10n.usageUpdatedMinutes(minutes);
  if (minutes < 1440) return l10n.usageUpdatedHours(Math.floor(minutes / 60));
  return l10n.usageUpdatedDays(Math.floor(minutes / 1440));
}
