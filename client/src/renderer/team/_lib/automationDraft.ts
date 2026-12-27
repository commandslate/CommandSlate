// An automation as its dialog edits it: every field the kinds of
// `when` need, flat, so switching kind keeps what was typed. `whenOf` turns
// it back into the engine's `when`, and `withSaved` puts it in the list.
import type { Automation } from "../../../engine/wire.ts";
import { l10n } from "../../l10n.ts";

export const EVERY = ["hourly", "daily", "weekdays", "weekly"] as const;
export const DAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] as const;
export const EVENTS = ["thread.finished", "thread.blocked", "check.failed", "file.changed", "bot.trigger"] as const;

export type WhenKind = "schedule" | "cron" | "event" | "webhook";
export type Every = (typeof EVERY)[number];
export type Day = (typeof DAYS)[number];
export type AutomationEvent = (typeof EVENTS)[number];

export type AutomationDraft = {
  /** The saved id; empty for a new one, which takes one from its name. */
  id: string;
  name: string;
  prompt: string;
  kind: WhenKind;
  every: Every;
  /** "HH:MM", for daily, weekdays and weekly. */
  at: string;
  /** "MM", for hourly. */
  minute: string;
  day: Day;
  cron: string;
  on: AutomationEvent;
  path: string;
  source: string;
  paused: boolean;
};

const text = (v: unknown): string => (typeof v === "string" ? v.trim() : "");
const pick = <T extends string>(all: readonly T[], v: string, fallback: T): T => (all.includes(v as T) ? (v as T) : fallback);

const BLANK: AutomationDraft = { id: "", name: "", prompt: "", kind: "schedule", every: "weekdays", at: "09:00", minute: "00", day: "mon", cron: "", on: "thread.finished", path: "", source: "", paused: false };

/** [a] as its dialog opens on it, or a new one's defaults: weekdays at 09:00. */
export function draftOf(a?: Automation): AutomationDraft {
  if (!a) return { ...BLANK };
  const w = a.when;
  const every = text(w.every);
  const at = text(w.at);
  const kind: WhenKind = text(w.on) === "webhook" ? "webhook" : text(w.on) ? "event" : text(w.cron) ? "cron" : "schedule";
  return {
    ...BLANK,
    id: a.id,
    name: a.name,
    prompt: a.prompt,
    kind,
    every: pick(EVERY, every, "weekdays"),
    at: every === "hourly" || !at ? BLANK.at : at.padStart(5, "0"),
    minute: every === "hourly" && at ? (at.split(":").pop() ?? "00").padStart(2, "0") : BLANK.minute,
    day: pick(DAYS, text(w.day).toLowerCase().slice(0, 3), "mon"),
    cron: text(w.cron),
    on: pick(EVENTS, text(w.on), "thread.finished"),
    path: text(w.path),
    source: text(w.source),
    paused: a.paused ?? false,
  };
}

/** [d]'s `when`, as the engine takes it. */
export function whenOf(d: AutomationDraft): Record<string, unknown> {
  if (d.kind === "webhook") return { on: "webhook" };
  if (d.kind === "cron") return { cron: d.cron.trim() };
  if (d.kind === "event") {
    if (d.on === "file.changed") return { on: d.on, path: d.path.trim() };
    if (d.on === "bot.trigger" && d.source.trim()) return { on: d.on, source: d.source.trim() };
    return { on: d.on };
  }
  if (d.every === "hourly") return { every: "hourly", at: `:${d.minute.padStart(2, "0")}` };
  if (d.every === "weekly") return { every: "weekly", day: d.day, at: d.at };
  return { every: d.every, at: d.at };
}

/** What stops [d] being saved, in words, or null. The engine checks again. */
export function problem(d: AutomationDraft): string | null {
  const a = l10n.automation;
  if (!d.name.trim()) return a.needsName;
  if (!d.prompt.trim()) return a.needsPrompt;
  if (d.kind === "schedule" && d.every === "hourly" && !/^[0-5]?\d$/.test(d.minute.trim())) return a.badMinute;
  if (d.kind === "schedule" && d.every !== "hourly" && !/^([01]?\d|2[0-3]):[0-5]\d$/.test(d.at.trim())) return a.badTime;
  if (d.kind === "cron" && d.cron.trim().split(/\s+/).length !== 5) return a.badCron;
  if (d.kind === "event" && d.on === "file.changed" && !d.path.trim()) return a.needsPath;
  return null;
}

/** An id from [name], unique among [taken]: letters, digits and -, as the engine takes. */
export function idFor(name: string, taken: readonly string[]): string {
  const base = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 32) || "automation";
  let id = base;
  for (let n = 2; taken.includes(id); n++) id = `${base}-${n}`;
  return id;
}

/** The list as saved: only what team.json keeps of each. */
const saved = (a: Automation): Automation => ({ id: a.id, name: a.name, prompt: a.prompt, when: a.when, paused: a.paused ?? false });

/** [list] with [d] in place of the one it edits, or added at the end. */
export function withSaved(list: readonly Automation[], d: AutomationDraft): Automation[] {
  const id = d.id || idFor(d.name, list.map((a) => a.id));
  const next: Automation = { id, name: d.name.trim(), prompt: d.prompt.trim(), when: whenOf(d), paused: d.paused };
  return d.id && list.some((a) => a.id === d.id) ? list.map((a) => (a.id === d.id ? next : saved(a))) : [...list.map(saved), next];
}

/** [list] without the automation [id]. */
export function without(list: readonly Automation[], id: string): Automation[] {
  return list.filter((a) => a.id !== id).map(saved);
}
