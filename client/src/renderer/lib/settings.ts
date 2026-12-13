// The app's settings this client reads, read from the settings.json the
// engine keeps through the store. Their defaults and how a stored value is
// read live in settingValues.ts, which needs no store; they are re-exported
// here, so a component imports both from one place.
import { useMemo } from "react";

import { useStore } from "../store.ts";
import { DEFAULT_SIDEBAR_ROWS, SIDEBAR_ROWS, settingOf, toolStepsOf, worktreesLayoutOf, type Settings, type SidebarRow, type ToolSteps, type WorktreesLayout } from "./settingValues.ts";

export * from "./settingValues.ts";

/** One setting's value: what is stored when it is of the right kind, else its default. */
export function useSetting<K extends keyof Settings>(key: K): Settings[K] {
  return useStore((s) => settingOf(s.settings, key));
}

export function useToolSteps(): ToolSteps {
  return toolStepsOf(useSetting("chatToolSteps"));
}

export function useWorktreesLayout(): WorktreesLayout {
  return worktreesLayoutOf(useSetting("worktreesLayout"));
}

/** A stored list of names, or null when it is not set. */
function useNames(key: string): string[] | null {
  // The stored value is selected as it is, so the store's snapshot stays the same object between reads.
  const value = useStore((s) => s.settings[key]);
  return useMemo(() => (Array.isArray(value) ? (value.filter((v) => typeof v === "string") as string[]) : null), [value]);
}

/** A stored object, or null when it is not set. */
export function useObject(key: string): Record<string, unknown> | null {
  return useStore((s) => {
    const value = s.settings[key];
    return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
  });
}

/** The sidebar rows shown: the stored list, else the default ones. */
export function useSidebarRows(): readonly SidebarRow[] {
  const stored = useNames("sidebarRows");
  return stored ? SIDEBAR_ROWS.filter((row) => stored.includes(row)) : DEFAULT_SIDEBAR_ROWS;
}

const NO_NAMES: readonly string[] = [];

/** The installed plugins' pages kept out of the thread list (lib/pluginPages.ts); every other page shows. */
export function useHiddenPluginPages(): readonly string[] {
  return useNames("hiddenPluginPages") ?? NO_NAMES;
}
