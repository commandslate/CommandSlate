// The icon pack every icon draws in: Settings > Icons. The window pushes the setting here, and each
// packed icon reads it, so a change redraws the icons in place.
import { useSyncExternalStore } from "react";

export type IconPack = "material" | "lucide" | "phosphor";

let pack: IconPack = "lucide";
const listeners = new Set<() => void>();

/** The pack for a key, with the app's default, Lucide, for anything unknown. */
export function setIconPack(key: unknown): void {
  const next: IconPack = key === "material" || key === "phosphor" ? key : "lucide";
  if (next === pack) return;
  pack = next;
  for (const listener of listeners) listener();
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

const current = () => pack;

/** The pack as it stands, outside React. */
export const currentIconPack = (): IconPack => pack;

/** Told each time the pack changes. */
export const subscribeIconPack = subscribe;

export function useIconPack(): IconPack {
  return useSyncExternalStore(subscribe, current, current);
}
