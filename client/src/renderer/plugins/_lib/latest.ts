// Keyboard handlers in the Interactive (data) group read their state from
// refs, not from the render they were made in. Keys can arrive faster than
// React redraws (a held key, keys sent back to back in one task), and a
// handler from the last render would act on the place before the last key.
import { useLayoutEffect, useRef, type MutableRefObject } from "react";

/**
 * A ref holding [value] as of the last commit, which a handler may also move
 * ahead the moment it acts, so the next key, even before a redraw, sees what
 * the last one did. After the redraw it holds the drawn value again.
 */
export function useLatest<T>(value: T): MutableRefObject<T> {
  const ref = useRef(value);
  useLayoutEffect(() => {
    ref.current = value;
  });
  return ref;
}

/** Whether [e] is a held Space or Enter repeating: it picks, drops or presses only on its first press. */
export const isHeldPress = (e: { key: string; repeat: boolean }): boolean => e.repeat && (e.key === " " || e.key === "Enter");
