// What a view read last, kept while the app runs, so opening it again shows
// that at once and its fresh read lands over the top instead of the view
// starting empty and jumping as it fills.

const kept = new Map<string, unknown>();

/** The value last kept under [key], if any. */
export function recall<T>(key: string): T | undefined {
  return kept.get(key) as T | undefined;
}

/** Keeps [value] under [key] for the next opening. */
export function remember<T>(key: string, value: T): T {
  kept.set(key, value);
  return value;
}

/** Forgets everything kept: each story starts from an empty app. */
export function forgetAll(): void {
  kept.clear();
}
