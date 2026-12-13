// Code splitting for surfaces the window does not draw on its first paint.
// Each lazy component is its own chunk, fetched the first time it renders
// or when `preload` asks for it. One already fetched draws at once, with no
// Suspense frame, so a preloaded page never flashes its fallback. While one
// is fetched it holds its own Suspense boundary, so it blanks only itself
// rather than the nearest boundary up the tree.
import { createElement, lazy, Suspense, useState, type ComponentType } from "react";

export type Lazy<C extends ComponentType<any>> = C & { preload: () => Promise<unknown> };

const preloads: Array<() => Promise<unknown>> = [];

/** `load()`'s export [name] as a component fetched on first use. Pass `{ preload: true }` only for the hottest surfaces. */
export function lazyNamed<K extends string, M extends Record<K, ComponentType<any>>>(
  load: () => Promise<M>,
  name: K,
  options?: { preload?: boolean },
): Lazy<M[K]> {
  let loaded: M[K] | undefined;
  let pending: Promise<M> | undefined;
  const preload = () =>
    (pending ??= load().then(
      (m) => ((loaded = m[name]), m),
      (error: unknown) => {
        // A failed fetch is retried on the next render rather than cached.
        pending = undefined;
        throw error;
      },
    ));
  const Suspending = lazy(() => preload().then((m) => ({ default: m[name] })));
  function Loaded(props: object) {
    // Fixed per mount, so a component never swaps type (and state) under itself.
    const [ready] = useState(() => loaded);
    if (ready) return createElement(ready as ComponentType<object>, props);
    return createElement(Suspense, { fallback: null }, createElement(Suspending as unknown as ComponentType<object>, props));
  }
  Loaded.displayName = `Lazy(${name})`;
  if (options?.preload) preloads.push(preload);
  return Object.assign(Loaded as unknown as M[K], { preload });
}

/** Fetches every lazy chunk once the window is idle, so the first open of each is instant. */
export function preloadLazyWhenIdle(): void {
  const run = () => void Promise.allSettled(preloads.map((p) => p()));
  if (typeof requestIdleCallback === "function") requestIdleCallback(run, { timeout: 5000 });
  else setTimeout(run, 2000);
}
