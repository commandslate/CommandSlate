// Sample plan usage for the bottom bar's usage bars and their panel, in each
// harness's own shape: Claude Code names its windows, Codex gives their
// lengths, Grok one figure from its log, Google Antigravity two windows for
// each group of models.
import type { HarnessUsage } from "../../src/engine/wire.ts";

const minutes = (n: number) => n * 60_000;
/** Read three minutes before the story opens, so the foot says how long ago. */
const READ = Date.now() - minutes(3);

export const CLAUDE: HarnessUsage = {
  provider: "claude",
  name: "Claude Code",
  known: true,
  percent: 42,
  windowLabel: "Session",
  windows: [
    { label: "Session", percent: 42, resetsAtMs: Date.now() + minutes(95) },
    { label: "Week (all models)", percent: 71, resetText: "Dec 2, 9am" },
    { label: "Week (Opus)", percent: 88.5, resetsAtMs: Date.now() + minutes(60 * 24 * 3) },
  ],
  readAtMs: READ,
};

export const CODEX: HarnessUsage = {
  provider: "codex",
  name: "Codex",
  known: true,
  percent: 64,
  windowMinutes: 300,
  windows: [
    { label: "primary", percent: 64, windowMinutes: 300, resetsAtMs: Date.now() + minutes(140) },
    { label: "secondary", percent: 23, windowMinutes: 10080, resetsAtMs: Date.now() + minutes(60 * 24 * 5) },
  ],
  readAtMs: READ,
};

export const GROK: HarnessUsage = {
  provider: "grok",
  name: "Grok",
  known: true,
  percent: 91,
  windowLabel: "Week",
  windows: [],
  loggedAtMs: Date.now() - minutes(60 * 26),
  readAtMs: READ,
};

/** No figure, and why. */
export const CLAUDE_UNKNOWN: HarnessUsage = { provider: "claude", name: "Claude Code", known: false, windows: [], unknown: "claudeFailed", readAtMs: READ };
export const CODEX_UNKNOWN: HarnessUsage = { provider: "codex", name: "Codex", known: false, windows: [], unknown: "codexNoSessions", readAtMs: READ };
export const GROK_STALE: HarnessUsage = { provider: "grok", name: "Grok", known: false, windows: [], unknown: "grokStale", loggedAtMs: Date.now() - minutes(60 * 24 * 9), readAtMs: READ };

/** Claude Code with its own note on how exact the figure is. */
export const CLAUDE_CAVEAT: HarnessUsage = { ...CLAUDE, caveat: "Figures are rounded by the CLI.", readAtMs: Date.now() - minutes(60 * 5) };

/** Google Antigravity's model groups, each with a five-hour and a weekly window. */
export const ANTIGRAVITY: HarnessUsage = {
  provider: "antigravity",
  name: "Google Antigravity",
  known: true,
  percent: 18,
  windowLabel: "Gemini Models (5 hours)",
  windowMinutes: 300,
  resetsAtMs: Date.now() + minutes(60 * 4),
  windows: [
    { label: "Gemini Models (week)", percent: 6.5, windowMinutes: 10080, resetsAtMs: Date.now() + minutes(60 * 24 * 6) },
    { label: "Gemini Models (5 hours)", percent: 18, windowMinutes: 300, resetsAtMs: Date.now() + minutes(60 * 4) },
    { label: "Claude and GPT models (week)", percent: 0, windowMinutes: 10080 },
    { label: "Claude and GPT models (5 hours)", percent: 0, windowMinutes: 300 },
  ],
  readAtMs: READ,
};

/** `agy usage` failed, or nobody is signed in. */
export const ANTIGRAVITY_UNKNOWN: HarnessUsage = { provider: "antigravity", name: "Google Antigravity", known: false, unknown: "antigravityNoFigure", windows: [], readAtMs: READ };

export const ALL = [CLAUDE, CODEX, GROK, ANTIGRAVITY];
