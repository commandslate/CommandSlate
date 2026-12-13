// Syntax colouring, loaded on first use: highlight.js and its languages are
// their own chunk (highlighterEngine.ts), so a window that shows no code
// never parses them. Before it lands code shows plain; `useHighlighter`
// redraws its caller when it does.
import { useSyncExternalStore, type ReactNode } from "react";

type Highlight = (language: string, text: string) => ReactNode | null;

let ready: Highlight | null = null;
let pending: Promise<Highlight> | null = null;
const listeners = new Set<() => void>();

/** Fetches the highlighter, once. */
export function loadHighlighter(): Promise<Highlight> {
  return (pending ??= import("./highlighterEngine.ts").then(
    (m) => {
      ready = m.highlight;
      for (const listener of listeners) listener();
      return m.highlight;
    },
    (error: unknown) => {
      pending = null;
      throw error;
    },
  ));
}

/** The highlighter if it has loaded, else null after asking for it. */
export function highlighterNow(): Highlight | null {
  if (!ready) void loadHighlighter().catch(() => {});
  return ready;
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};
const now = () => ready;

/** The highlighter once it has loaded, asking for it on first use; a component reading it redraws when it lands. */
export function useHighlighter(): Highlight | null {
  const highlight = useSyncExternalStore(subscribe, now, now);
  if (!highlight) void loadHighlighter().catch(() => {});
  return highlight;
}
