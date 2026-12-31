// The app's settings this client reads, each with the value it has when it
// is not set, and how a stored value is read: no React and no store, so a
// test can load it. lib/settings.ts adds the hooks that read the store.
import { INTERFACE_SCALE } from "../../shared/bridge.ts";

export const TERMINAL_FONT_SIZES = { min: 8, max: 20, default: 12 };

/** In minutes. */
export const AUTO_SUSPEND_GRACE_DEFAULT = 20;

/** In minutes; the engine's own default too (`settings::agent_run_idle`). */
export const AGENT_RUN_IDLE_DEFAULT = 20;

/** Settings > Terminal's idle stop choices, in minutes; 0 is never. */
export const AGENT_RUN_IDLE_CHOICES = [5, 10, 20, 30, 60, 120, 0];

/** `SidebarRow`, in its order. */
export const SIDEBAR_ROWS = ["team"] as const;
export type SidebarRow = (typeof SIDEBAR_ROWS)[number];

/** Each shows until turned off in Settings. */
export const DEFAULT_SIDEBAR_ROWS: readonly SidebarRow[] = SIDEBAR_ROWS;

/** The scales Settings > Interface offers and the View menu steps through. */
export const INTERFACE_SCALES = [0.8, 0.9, 1, 1.1, 1.25, 1.5] as const;

/** The offered scale one step [up] or down from [scale], which may be a hand-edited one between two. */
export function scaleStep(scale: number, up: boolean): number {
  const next = up ? INTERFACE_SCALES.find((s) => s > scale) : INTERFACE_SCALES.findLast((s) => s < scale);
  return next ?? scale;
}

const DEFAULTS = {
  /** How large the window draws, within `INTERFACE_SCALE`; 1 is its own size. */
  interfaceScale: 1,
  /** "light" or "dark"; read only while no named theme is pinned. */
  themeMode: "dark",
  /** A named theme's key; blank is Default, which follows themeMode. */
  themeId: "",
  colorVision: "standard",
  iconPack: "lucide",
  /** Where menus have a native form (macOS): "themed" draws them on the page, "system" pops the OS's own. */
  menuStyle: "themed",
  /** Blank follows the system. */
  language: "",
  /** 0 frosted to 1 clear. */
  backdropClarity: 0.5,
  /** 0 none to 1 full. */
  backdropTint: 1,
  /** A `ToolSteps`; read through `toolStepsOf`. */
  chatToolSteps: "collapsed",
  /** A chat fills its panel, however wide, in place of reading as a column. */
  chatFullWidth: false,
  /** What Enter does with a message while the agent replies: "queue" holds it for the reply's end, "steer" sends it into the reply. */
  sendDuringReply: "queue",
  /** Blank is the client's own monospace stack. */
  terminalFontFamily: "",
  terminalFontSize: TERMINAL_FONT_SIZES.default,
  terminalLigatures: false,
  /** "block", "bar" or "underline". */
  terminalCursorStyle: "block",
  terminalCursorBlink: true,
  closeAgentRunsOnExit: true,
  /** Minutes an agent's run may sit idle before the engine stops it; 0 is never (runlife1). */
  agentRunIdleMinutes: AGENT_RUN_IDLE_DEFAULT,
  /** Blank is the default folder for worktrees. */
  worktreesRoot: "",
  /** A `WorktreesLayout`; read through `worktreesLayoutOf`. */
  worktreesLayout: "comfortable",
  hideClaudeAttribution: true,
  loadClaudeAiConnectors: false,
  /** Claude chats, threads' and teammates', start through the `slate-agent` CLI. */
  slateAgent: false,
  sessionDaemon: true,
  autoSuspend: true,
  autoSuspendGraceMinutes: AUTO_SUSPEND_GRACE_DEFAULT,
  autoSyncRemotes: true,
  /** The engine fetches every linked repo on its own clock while a window is open (rust/engine/src/background_fetch.rs). */
  backgroundFetch: true,
  /** shelf1: which finished threads the engine moves out of the list (rust/engine/src/settings.rs keeps the same defaults). */
  tidyMergedThreads: true,
  tidyQuietDays: 30,
  agentCliAutoUpdate: true,
  eventLogEnabled: false,
  autoUpdateOnStart: true,
  earlyBuilds: false,
  /** Read-aloud's neural engine, "kokoro" or "piper"; each keeps its own voice pick. */
  voiceEngine: "kokoro",
  /** `kokoro:<id>` or an OS voice's name; blank is the engine's default voice. */
  voiceId: "",
  /** `piper:<id>`; blank is Piper's default voice. */
  piperVoiceId: "",
  /** Read-aloud's pace, 0 to 1; 0.5 is normal speed. */
  voiceRate: 0.5,
};

export type Settings = typeof DEFAULTS;

/**
 * Whether [key] holds a value of its own in [stored]: for a key with a
 * default here, one that reads as something other than that default; for
 * any other key (a list or an object the app keeps), anything stored but
 * an empty one. Those keys' editors store nothing for their default.
 */
export function changedFromDefault(stored: Record<string, unknown>, key: string): boolean {
  const value = stored[key];
  if (value === undefined || value === null) return false;
  if (key === "sidebarRows") {
    const on = Array.isArray(value) ? SIDEBAR_ROWS.filter((row) => value.includes(row)) : DEFAULT_SIDEBAR_ROWS;
    return on.length !== DEFAULT_SIDEBAR_ROWS.length || on.some((row) => !DEFAULT_SIDEBAR_ROWS.includes(row));
  }
  if (!(key in DEFAULTS)) return typeof value !== "object" || Object.keys(value).length > 0;
  return settingOf(stored, key as keyof Settings) !== DEFAULTS[key as keyof Settings];
}

/** [key] read out of the stored settings as `useSetting` reads it. */
export function settingOf<K extends keyof Settings>(stored: Record<string, unknown>, key: K): Settings[K] {
  const value = stored[key];
  if (typeof value !== typeof DEFAULTS[key]) return DEFAULTS[key];
  // Ranged numbers are clamped on read too, so a hand-edited value cannot break what reads them.
  const range = RANGES[key];
  if (range && typeof value === "number") {
    if (!Number.isFinite(value)) return DEFAULTS[key];
    return Math.min(range.max, Math.max(range.min, range.whole ? Math.round(value) : value)) as Settings[K];
  }
  return value as Settings[K];
}

/**
 * How much of a turn's work a chat shows, from every step to none:
 * "expanded" draws each step, "collapsed" folds a turn's steps behind one
 * row, "hideSuccessful" leaves out the steps that worked, and "quiet" leaves
 * only what was said and what needs the operator.
 */
export const TOOL_STEPS = ["expanded", "collapsed", "hideSuccessful", "quiet"] as const;
export type ToolSteps = (typeof TOOL_STEPS)[number];

/** A stored `chatToolSteps`; a value this client does not know reads as the default. */
export const toolStepsOf = (value: unknown): ToolSteps => TOOL_STEPS.find((mode) => mode === value) ?? "collapsed";

/** How the Worktrees dialog lists worktrees: two-line rows, or one of the denser layouts. */
export const WORKTREES_LAYOUTS = ["comfortable", "inline", "table", "dots", "tiles"] as const;
export type WorktreesLayout = (typeof WORKTREES_LAYOUTS)[number];

/** A stored `worktreesLayout`; a value this client does not know reads as the default. */
export const worktreesLayoutOf = (value: unknown): WorktreesLayout => WORKTREES_LAYOUTS.find((layout) => layout === value) ?? "comfortable";

const RANGES:Partial<Record<keyof Settings, { min: number; max: number; whole?: boolean }>> = {
  interfaceScale: INTERFACE_SCALE,
  terminalFontSize: { min: TERMINAL_FONT_SIZES.min, max: TERMINAL_FONT_SIZES.max, whole: true },
  backdropClarity: { min: 0, max: 1 },
  backdropTint: { min: 0, max: 1 },
};
