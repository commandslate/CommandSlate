// What Settings knows about its settings beyond their values: the open
// space's own defaults, which settings differ from their default, what
// resetting a set of them writes, and whether a row answers a search.
import { changedFromDefault } from "../../lib/settingValues.ts";

/**
 * The open space's settings as a section reads them when nothing is stored.
 * The engine fills the prompts' defaults itself, so they are blank here.
 */
export const WORKSPACE_DEFAULTS = {
  custom_system_prompt: "",
  allow_operator_questions: true,
  thread_namer_prompt: "",
  pr_text_prompt: "",
  unattended_tool_policy: "pause",
  watch_end_action: "notify",
  diff_base: "remote",
  auto_merge_request: true,
  worker_scope_enforcement: "warn",
  wire_workspace_mcp_servers: false,
  // Unset follows the composer's Run on pick (`showsOnComputer`), so either stored value is a change.
  show_on_paired_computers: null,
  // The agent, model and reasoning level new work here starts on; unset
  // follows each start's own rule (Claude, else the first that can run).
  default_agent: null,
  default_model: null,
  default_effort: null,
} as const;

export type WorkspaceKey = keyof typeof WORKSPACE_DEFAULTS;

/** What a space starts new work on when nothing is picked; null where it sets nothing. */
export type SpaceDefaults = { agent: string | null; model: string | null; effort: string | null };

export const NO_SPACE_DEFAULTS: SpaceDefaults = { agent: null, model: null, effort: null };

/** A space's stored `default_*` keys as [SpaceDefaults]; blank text is nothing set. */
export function spaceDefaultsOf(values: Record<string, unknown>): SpaceDefaults {
  const word = (key: WorkspaceKey): string | null => {
    const value = values[key];
    return typeof value === "string" && value.trim() !== "" ? value.trim() : null;
  };
  return { agent: word("default_agent"), model: word("default_model"), effort: word("default_effort") };
}

type Harness = { id: string; installed: boolean; models: { id: string }[]; efforts: string[] };

/**
 * The agent a start with nothing picked goes on: the space's own while the
 * engine lists it installed; null when the space sets none or names one
 * that cannot run here, so the caller keeps its own rule.
 */
export function spaceAgent<P extends Harness>(defaults: SpaceDefaults, providers: readonly P[]): P | null {
  return providers.find((p) => p.id === defaults.agent && p.installed) ?? null;
}

/**
 * The space's default as a pick: its agent, and its model and reasoning
 * level where that agent offers them (else the agent's own). Null as
 * [spaceAgent] is.
 */
export function spaceTuning<P extends Harness & { defaultModel?: string; defaultEffort?: string }>(
  defaults: SpaceDefaults,
  providers: readonly P[],
): { provider: string; model?: string; effort?: string } | null {
  const agent = spaceAgent(defaults, providers);
  if (!agent) return null;
  const model = defaults.model ?? agent.defaultModel;
  const effort = defaults.effort && agent.efforts.includes(defaults.effort) ? defaults.effort : agent.defaultEffort;
  return { provider: agent.id, model, effort };
}

/** Whether the space's [key] holds a value other than its default; blank text is no value. */
export function workspaceChanged(values: Record<string, unknown>, key: WorkspaceKey): boolean {
  const value = values[key];
  if (value === undefined || value === null) return false;
  if (typeof value === "string" && value.trim() === "") return false;
  return value !== WORKSPACE_DEFAULTS[key];
}

/** The app keys among [keys] that differ from their default. */
export function changedAppKeys(stored: Record<string, unknown>, keys: readonly string[]): string[] {
  return keys.filter((key) => changedFromDefault(stored, key));
}

/** The space keys among [keys] that differ from their default. */
export function changedWorkspaceKeys(values: Record<string, unknown>, keys: readonly WorkspaceKey[]): WorkspaceKey[] {
  return keys.filter((key) => workspaceChanged(values, key));
}

/** What a reset of [keys] writes: each cleared, so the default applies and nothing is stored for it. */
export function resetValues<K extends string>(keys: readonly K[]): Record<K, null> {
  return Object.fromEntries(keys.map((key) => [key, null])) as Record<K, null>;
}

/**
 * Page ids that name no category, and the `<page>#<part>` holding their
 * settings, so a link saved with an older id (or an older page's part)
 * still lands on them.
 */
export const PAGE_ALIASES: Readonly<Record<string, string>> = {
  appearance: "general",
  "general#notifications": "notifications",
  "general#threadRows": "sidebar#threadRows",
  "general#subThreadRows": "sidebar#subThreadRows",
  threads: "agents#threads",
  permissions: "agents#permissions",
  integrations: "providers",
  "connections#integrations": "providers",
  plugins: "plugins",
  "connections#plugins": "plugins",
  "connections#localModels": "localModels",
  outsideAgents: "connections#outsideAgents",
  diagnostics: "privacy#diagnostics",
};

/** A page asked for (`general`, `privacy#diagnostics`, or an id in `PAGE_ALIASES`) as the category to open and the part of it to scroll to. */
export function settingsTarget(asked: string): { page: string; part: string | null } {
  const [page = "", part = ""] = (PAGE_ALIASES[asked] ?? asked).split("#");
  return { page, part: part || null };
}

/** A typed search as its words, lowercased; none for a blank search. */
export function searchWords(query: string): string[] {
  return query.toLowerCase().split(/\s+/).filter(Boolean);
}

/** Whether every one of [asked] is in [texts] taken together. No words match everything. */
export function matchesSearch(asked: readonly string[], texts: readonly (string | null | undefined)[]): boolean {
  if (asked.length === 0) return true;
  const text = texts.filter(Boolean).join(" ").toLowerCase();
  return asked.every((word) => text.includes(word));
}
