// Any lucide-react icon by name, for a plugin that names one. The full set is
// its own chunk (lucideAll.ts), fetched the first time a name is asked for;
// until it lands a name reads as unknown, and `useLucideByName` redraws its
// caller when it does.
import type { LucideIcon } from "lucide-react";
import { useSyncExternalStore } from "react";

let lookup: ((name: string) => LucideIcon | undefined) | null = null;
let pending: Promise<void> | null = null;
const listeners = new Set<() => void>();

function load(): void {
  pending ??= import("./lucideAll.ts").then(
    (m) => {
      lookup = m.lucideNamed;
      for (const listener of listeners) listener();
    },
    () => {
      pending = null;
    },
  );
}

/** The icon lucide-react exports as [name], once the set has loaded; undefined before then or for no such icon. */
export function lucideNamed(name: string): LucideIcon | undefined {
  if (lookup) return lookup(name);
  load();
  return undefined;
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};
const loaded = () => lookup !== null;

/** Whether the full set has loaded; a component that looks icons up by name reads it to redraw when it does. */
export const useLucideByName = (): boolean => useSyncExternalStore(subscribe, loaded, loaded);
