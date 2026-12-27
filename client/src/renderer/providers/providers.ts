// What the client knows about a harness comes from the engine's `providers`
// answer: its name, its models and its reasoning levels. Nothing here names
// a harness, so a provider added to the engine shows up with no change.
import { useEffect, useMemo } from "react";

import type { Provider } from "../../engine/wire.ts";
import { l10n } from "../l10n.ts";
import { NO_SPACE_DEFAULTS, spaceTuning, type SpaceDefaults } from "../settings/_lib/model.ts";
import { loadSpaceDefaults, useStore } from "../store.ts";

export type Model = Provider["models"][number];

/** What an agent runs on: its harness, and the model, reasoning level and extra picked for it. */
export type Tuning = { provider: string; model?: string; effort?: string; boost?: string };

/**
 * One change to a tuning; what is left out is kept. A `provider` other than
 * the tuning's own is a model picked under another agent's tab: the agent
 * changes with it.
 */
export type TuningPick = { provider?: string; model?: string; effort?: string; boost?: boolean };

/** Whether [pick] moves [tuning] to another agent. */
export const changesAgent = (tuning: Tuning, pick: TuningPick): boolean => pick.provider !== undefined && pick.provider !== tuning.provider;

/** [tuning] after [pick], as the engine would store it. Another agent starts on the reasoning level picked with it, else its own, with no extra. */
export function picked(tuning: Tuning, pick: TuningPick, providers: Provider[]): Tuning {
  if (changesAgent(tuning, pick)) {
    const next = providers.find((p) => p.id === pick.provider);
    return { provider: pick.provider!, model: pick.model ?? next?.defaultModel, effort: pick.effort ?? next?.defaultEffort };
  }
  const provider = providers.find((p) => p.id === tuning.provider);
  const boost = pick.boost === undefined ? tuning.boost : pick.boost ? provider?.boost : undefined;
  return { provider: tuning.provider, model: pick.model ?? tuning.model, effort: pick.effort ?? tuning.effort, boost };
}

/** The open space's default agent, model and reasoning level as stored, read once per space; nothing set while unread. */
export function useSpaceDefaults(): SpaceDefaults {
  const dir = useStore((s) => s.workspaceDir);
  const defaults = useStore((s) => (dir ? s.spaceDefaults[dir] : undefined));
  useEffect(() => {
    if (dir && defaults === undefined) void loadSpaceDefaults(dir);
  }, [dir, defaults]);
  return defaults ?? NO_SPACE_DEFAULTS;
}

/** The open space's default as a pick; null while unread, unset, or on an agent that cannot run here. */
export function useSpaceTuning(): Tuning | null {
  const defaults = useSpaceDefaults();
  const providers = useStore((s) => s.providers);
  return useMemo(() => spaceTuning(defaults, providers), [defaults, providers]);
}

/** The engine runs every agent's chat, so a thread can be on any of them. */
export function useEveryAgentRuns(): boolean {
  return useStore((s) => s.status?.capabilities?.includes("run2") ?? false);
}

/** The provider with this id, once the engine has listed them. */
export function useProvider(id: string | undefined): Provider | undefined {
  return useStore((s) => s.providers.find((p) => p.id === id));
}

/** Whether the operator added this agent by its command (acpa1). It runs threads; it is no teammate and writes no titles or messages. */
export const isAddedAgent = (id: string): boolean => id.startsWith("acp-");

/** Why a picker for something other than a thread greys an added agent. */
export const threadsOnly = (agent: Provider): string | undefined => (isAddedAgent(agent.id) ? l10n.acpAgents.threadsOnly(agent.name) : undefined);

/** What to call a provider: the engine's name for it, else its id. */
export function providerName(providers: Provider[], id: string | undefined): string {
  return providers.find((p) => p.id === id)?.name ?? id ?? "";
}

/** A model's name: the provider's own, else the id as the CLI takes it. */
export function modelName(provider: Provider | undefined, id: string | undefined): string {
  return provider?.models.find((m) => m.id === id)?.name ?? id ?? "";
}

/** A reasoning level's name; one this client has no word for reads as its id. */
export function effortName(effort: string): string {
  return (l10n.efforts as Record<string, string>)[effort] ?? effort;
}

/** Levels that spend noticeably more of the operator's limits. */
export const effortIsHeavy = (effort: string): boolean => effort === "max" || effort === "ultra";

type BoostWords = { name: string; on: string; off: string };

/** A provider's extra in words; one this client has no words for reads as its id. */
export function boostWords(boost: string): BoostWords {
  return (l10n.boosts as Record<string, BoostWords>)[boost] ?? { name: boost, on: "", off: "" };
}

/** A pick in one line, for a tooltip: "Claude Code: Opus, Medium reasoning, Ultracode". */
export function describePick(provider: Provider, pick: { model?: string; effort?: string; boost?: string }): string {
  const model = modelName(provider, pick.model);
  const boost = pick.boost && boostWords(pick.boost).name;
  if (!pick.effort) {
    return boost ? l10n.modelPickerSummaryNoEffortBoost(provider.name, model, boost) : l10n.modelPickerSummaryNoEffort(provider.name, model);
  }
  const effort = effortName(pick.effort);
  return boost ? l10n.modelPickerSummaryBoost(provider.name, model, effort, boost) : l10n.modelPickerSummary(provider.name, model, effort);
}
