// The interface scale: the main process zooms the window and its frame
// (`main/interfaceScale.ts`), and answers with what the page now draws of that
// frame, which `shell/TrafficLights.tsx` reads. Store-free, so the lights
// stand on their own should the app fail to draw.
import { useSyncExternalStore } from "react";

import type { WindowFrame } from "../../shared/bridge.ts";
import { INTERFACE_SCALE } from "../../shared/bridge.ts";

/** The last scale, so a window opens at it before the engine has said its settings. */
const KEPT = "cs.interfaceScale";

let frame: WindowFrame = { drawsLights: false, focused: true };
const readers = new Set<() => void>();

function frameMoved(next: WindowFrame): void {
  frame = next;
  for (const read of readers) read();
}

export const useWindowFrame = (): WindowFrame =>
  useSyncExternalStore(
    (read) => {
      readers.add(read);
      return () => void readers.delete(read);
    },
    () => frame,
  );

/** Draws the window at [scale]. */
export function applyInterfaceScale(scale: number): void {
  localStorage.setItem(KEPT, String(scale));
  void window.commandslate.interfaceScale(scale).then((next) => next && frameMoved(next));
}

/** Opens the window at the scale it last had, and follows its frame from here on. */
export function startInterfaceScale(): void {
  window.commandslate.onEvent((event) => {
    if (event.type === "windowFrame") frameMoved(event.frame);
  });
  const kept = Number(localStorage.getItem(KEPT) ?? 1);
  applyInterfaceScale(kept >= INTERFACE_SCALE.min && kept <= INTERFACE_SCALE.max ? kept : 1);
}
