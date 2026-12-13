// Seeds the renderer's store for a story through its own exports. The store
// keeps its state private and only its actions replace it, so a seed is
// written into the object `getState()` hands out: components read it on
// their first render, and `updateStore` tells mounted ones it moved.
import { getState, setKeyCapturing, type State } from "../../src/renderer/store.ts";

/** A story's store, as `parameters.store` gives it: a patch, or one built from the fresh state. */
export type StoreSeed = Partial<State> | ((fresh: State) => Partial<State>);

/** The state as the store starts it, before any story; every story starts from it again. */
const fresh: State = { ...getState() };

const patchOf = (seed: StoreSeed | undefined): Partial<State> => (typeof seed === "function" ? seed({ ...fresh }) : (seed ?? {}));

/**
 * Puts the store back to its start, then applies [seed]. Run before a story
 * mounts (the preview does, from `parameters.store`); it notifies no one, so
 * the story going away never renders the next one's state.
 */
export function seedStore(seed?: StoreSeed): void {
  Object.assign(getState(), fresh, patchOf(seed));
}

/** Applies [seed] over the current state and re-renders whatever reads it, for a play function or a story's own buttons. */
export function updateStore(seed: StoreSeed): void {
  const patch = typeof seed === "function" ? seed({ ...getState() }) : seed;
  Object.assign(getState(), patch);
  // A no-op write through a real setter, which is what notifies the store's listeners.
  setKeyCapturing(getState().keyCapturing);
}
