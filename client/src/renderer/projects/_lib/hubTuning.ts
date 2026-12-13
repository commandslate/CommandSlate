// The model pick for a thread that does not exist yet. A space with a
// default agent starts each new thread on it; otherwise the pick is kept on
// this machine, so the next new thread starts on what the last one ran on.
// It is given to the engine once the thread is there.
import { useState } from "react";

import type { Provider } from "../../../engine/wire.ts";
import { picked, useSpaceTuning, type Tuning, type TuningPick } from "../../providers/providers.ts";

const KEY = "cs.hubTuning";

function stored(providers: Provider[]): Tuning | null {
  const first = providers[0];
  if (!first) return null;
  try {
    const kept = JSON.parse(localStorage.getItem(KEY) ?? "null") as Tuning | null;
    if (kept && providers.some((p) => p.id === kept.provider)) return kept;
  } catch {
    // A damaged pick is no pick.
  }
  return { provider: first.id };
}

/**
 * The hub's pick, null until the engine has listed its providers, and how to
 * change it. It starts on the open space's default where it sets one, else
 * on the pick kept here; a pick made in the box wins.
 */
export function useHubTuning(providers: Provider[]): [Tuning | null, (pick: TuningPick) => void] {
  const [changed, setChanged] = useState<Tuning | null>(null);
  const space = useSpaceTuning();
  const tuning = changed ?? space ?? stored(providers);
  const pick = (change: TuningPick) => {
    if (!tuning) return;
    const next = picked(tuning, change, providers);
    localStorage.setItem(KEY, JSON.stringify(next));
    setChanged(next);
  };
  return [tuning, pick];
}
