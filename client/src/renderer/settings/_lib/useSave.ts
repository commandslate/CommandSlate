import { useState } from "react";

import { diagnostics } from "../../diagnostics/diagnostics.ts";
import { changedFromDefault } from "../../lib/settings.ts";
import { setSettings, useStore } from "../../store.ts";

/**
 * Stores app settings and keeps the engine's refusal, if it gives one, to
 * show beside them. A null value clears its key, so the default applies.
 */
export function useSave() {
  const [refused, setRefused] = useState<string | null>(null);
  /** Writes [values] in one ask; the promise fails with the refusal, which also shows. */
  const saveAll = (values: Record<string, unknown>): Promise<void> => {
    setRefused(null);
    return setSettings(values).catch((e: Error) => {
      diagnostics.record("settings", "Could not save a setting", { error: e, context: { keys: Object.keys(values).join(", ") } });
      setRefused(e.message);
      throw e;
    });
  };
  const save = (key: string, value: unknown) => {
    saveAll({ [key]: value }).catch(() => {});
  };
  return { refused, save, saveAll };
}

/**
 * A row's changed mark and Reset for app setting [key]: changed while it
 * differs from its default, and Reset clears it through [save].
 */
export function useDefaultOf(save: (key: string, value: unknown) => void) {
  const stored = useStore((s) => s.settings);
  return (key: string) => ({ changed: changedFromDefault(stored, key), onReset: () => save(key, null) });
}
