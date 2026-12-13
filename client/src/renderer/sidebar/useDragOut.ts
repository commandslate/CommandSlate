// Dragging a thread's or teammate's row out of the window pops it out into a
// window of its own, under the pointer: one hook both rows use.
import { useEffect, useRef, type DragEvent } from "react";

import { dragOutRow } from "../store.ts";
import { watchDragOut, type DragOutWatch } from "./dragOutside.ts";

/** Handlers for the row's own dragstart and dragend; [row] is what pops out. */
export function useDragOut(row: ({ thread: string } | { teammate: string }) & { workspaceDir?: string }): { start: (e: DragEvent) => void; end: (e: DragEvent) => void } {
  const watch = useRef<DragOutWatch | null>(null);
  // A row gone mid-drag never sees its dragend: stop listening anyway.
  useEffect(() => () => void watch.current?.end(), []);
  return {
    start: (e) => {
      watch.current?.end();
      watch.current = watchDragOut(e);
    },
    end: (e) => {
      const seen = watch.current?.end(e);
      watch.current = null;
      if (seen) dragOutRow(row, seen);
    },
  };
}
