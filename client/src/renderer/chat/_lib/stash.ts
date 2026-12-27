// The prompts set aside from composers, as the main process keeps them
// (main/promptStash.ts): one list for every chat, window and tab.
import { useSyncExternalStore } from "react";

import type { PromptDraft, StashedPrompt } from "../../../shared/bridge.ts";
import { l10n } from "../../l10n.ts";
import { leaf } from "../../lib/paths.ts";
import { notify } from "../../store.ts";

const bridge = window.commandslate;
const NONE: readonly StashedPrompt[] = [];

let prompts: readonly StashedPrompt[] | null = null;
let listening = false;
const watching = new Set<() => void>();

/** Rereads the list; one that cannot be read leaves what is shown. */
export async function loadStash(): Promise<void> {
  try {
    prompts = await bridge.promptStash();
  } catch (e) {
    notify("error", [l10n.stash.unreadable(e instanceof Error ? e.message : String(e))]);
  }
  for (const heard of watching) heard();
}

const watch = (heard: () => void) => {
  watching.add(heard);
  if (!listening) {
    listening = true;
    bridge.onEvent((event) => event.type === "promptStash" && void loadStash());
    void loadStash();
  }
  return () => watching.delete(heard);
};
const now = () => prompts ?? NONE;

export const useStash = (): readonly StashedPrompt[] => useSyncExternalStore(watch, now, now);

/** Sets [draft] aside. False when it could not be, which is said. */
export async function stashDraft(draft: PromptDraft): Promise<boolean> {
  const kept = await bridge.stashPrompt(draft).catch((e: unknown) => ({ ok: false as const, why: "failed" as const, os: e instanceof Error ? e.message : String(e) }));
  if (!kept.ok) notify("error", [kept.why === "full" ? l10n.stash.full : kept.os ? l10n.stash.failed(kept.os) : l10n.stash.failedPlain]);
  return kept.ok;
}

/** Takes [prompt] out of the stash once a box holds it, and says which of its files are gone. */
export async function takeStashed(prompt: StashedPrompt): Promise<void> {
  if (prompt.missing) notify("warning", [l10n.stash.filesGone(prompt.missing.map(leaf).join(", "))]);
  await bridge.unstashPrompt(prompt.id, false).catch(() => false);
}
