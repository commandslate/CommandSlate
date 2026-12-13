// Insights rows as the engine's `insights` reply carries them: a fortnight of
// tasks on a few models, some merged, some closed unmerged, one with no cost
// reported, and one from the month before.
import type { InsightsThread, InsightsUsage } from "../../src/renderer/insights/_lib/insights.ts";
import { dayKey } from "../../src/renderer/insights/_lib/insights.ts";

const DAY = 86_400_000;
const today = new Date();
const at = (daysAgo: number) => new Date(today.getFullYear(), today.getMonth(), today.getDate() - daysAgo, 14).getTime();

/** Where each depth band ends, in turns, and how much dearer a turn in it is. */
const BAND_ENDS = [5, 15, 30, Infinity];
const BAND_WEIGHT = [1, 2, 3.4, 5];

function usage(turns: number, output: number, cost: number | null, extra: Partial<InsightsUsage> = {}): InsightsUsage {
  return { turns, inputTokens: turns * 40, outputTokens: output, cacheReadTokens: output * 110, cacheWriteTokens: output * 4, costUsd: cost, costedTurns: cost === null ? 0 : turns, ...extra };
}

function task(id: string, title: string, provider: string, model: string, spread: [number, number, number, number | null][], more: Partial<InsightsThread> = {}): InsightsThread {
  // Oldest day first, each day's turns cut into the engine's depth bands: a turn deeper in costs more.
  let taken = 0;
  const days = [...spread]
    .sort((a, b) => b[0] - a[0])
    .flatMap(([ago, turns, output, cost]) => {
      const inBand = [0, 0, 0, 0];
      for (let i = 0; i < turns; i++) inBand[BAND_ENDS.findIndex((end) => taken + i < end)]! += 1;
      taken += turns;
      const weight = inBand.reduce((a, n, band) => a + n * BAND_WEIGHT[band]!, 0);
      return inBand.flatMap((n, depth) => {
        const part = (n * BAND_WEIGHT[depth]!) / weight;
        return n === 0 ? [] : [{ ...usage(n, Math.round(output * part), cost === null ? null : cost * part), day: dayKey(new Date(at(ago))), model, depth }];
      });
    });
  const sum = (f: (d: InsightsUsage) => number) => days.reduce((a, d) => a + f(d), 0);
  const costed = days.filter((d) => d.costUsd !== null);
  return {
    id, title, provider, closed: false,
    turns: sum((d) => d.turns), inputTokens: sum((d) => d.inputTokens), outputTokens: sum((d) => d.outputTokens),
    cacheReadTokens: sum((d) => d.cacheReadTokens), cacheWriteTokens: sum((d) => d.cacheWriteTokens),
    costUsd: costed.length ? costed.reduce((a, d) => a + d.costUsd!, 0) : null, costedTurns: sum((d) => d.costedTurns),
    firstAt: at(Math.max(...spread.map((s) => s[0]))), lastAt: at(Math.min(...spread.map((s) => s[0]))) + 3 * DAY / 24,
    models: [{ ...usage(sum((d) => d.turns), sum((d) => d.outputTokens), costed.length ? costed.reduce((a, d) => a + d.costUsd!, 0) : null), model }],
    days, ...more,
  };
}

export const INSIGHTS: InsightsThread[] = [
  task("t-1", "Add Antigravity CLI chat provider", "claude", "claude-opus-5-5", [[0, 14, 160_000, 15.2], [1, 9, 117_876, 10.98]]),
  task("t-2", "Teammates on any harness (React + engine)", "claude", "claude-opus-5-5", [[1, 22, 142_193, 30.4], [2, 24, 130_000, 14]]),
  task("t-3", "bug fix → hotfix", "claude", "claude-sonnet-5-5", [[2, 11, 164_306, 4.34]]),
  task("t-4", "Customisable bottom bar with reorderable turns", "claude", "claude-opus-5-5", [[3, 5, 56_130, 5.55]], { closed: true, outcome: "merged" }),
  task("t-5", "Agent browser support without annotation feedback", "codex", "gpt-5.5-codex", [[5, 8, 40_421, null]], { closed: true, outcome: "abandoned" }),
  task("t-6", "Linux tray status indicator for agents", "claude", "claude-opus-5-5", [[6, 1, 23_097, 1.72]]),
  task("t-7", "Surface running sub-thread state in chat", "grok", "grok-5", [[8, 7, 33_698, 2.87]]),
  task("t-8", "Add global UI scale slider", "claude", "claude-haiku-5-5", [[11, 6, 10_505, 0.54]], { closed: true, outcome: "merged" }),
  task("t-9", "Rewrite the deck layout engine", "claude", "claude-opus-5-5", [[13, 9, 96_000, 9.1], [14, 6, 61_000, 5.3]], { closed: true, outcome: "abandoned" }),
  // The month before, for the range's comparison.
  task("t-10", "Phone pairing over the relay", "claude", "claude-sonnet-5-5", [[38, 12, 140_000, 31.5], [44, 9, 90_000, 20.25]], { closed: true, outcome: "merged" }),
];
