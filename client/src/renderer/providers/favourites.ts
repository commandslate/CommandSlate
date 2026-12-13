// The models starred in the picker, as `provider/model`, kept on this
// machine so the Favourites tab is the same on every thread.
import { useSyncExternalStore } from "react";

const KEY = "cs.modelFavourites";
const listeners = new Set<() => void>();

function read(): ReadonlySet<string> {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(KEY) ?? "[]");
    return new Set(Array.isArray(stored) ? stored.filter((s): s is string => typeof s === "string") : []);
  } catch {
    return new Set();
  }
}

let favourites = read();

export const favouriteKey = (provider: string, model: string): string => `${provider}/${model}`;

export function toggleFavourite(provider: string, model: string): void {
  const next = new Set(favourites);
  const key = favouriteKey(provider, model);
  if (!next.delete(key)) next.add(key);
  favourites = next;
  localStorage.setItem(KEY, JSON.stringify([...next].sort()));
  for (const listener of listeners) listener();
}

export function useFavourites(): ReadonlySet<string> {
  return useSyncExternalStore(
    (listener) => (listeners.add(listener), () => listeners.delete(listener)),
    () => favourites,
  );
}
