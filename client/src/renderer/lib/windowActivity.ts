// Tracks whether this window is both visible and focused, marking <html> with
// `data-window-inactive` while it is not so CSS animations, videos and backdrop
// scenes pause instead of driving GPU frames in background windows.

type Listener = (active: boolean) => void;

const listeners = new Set<Listener>();
let tracked = false;
let active = true;

/** Whether the window is currently visible and focused. */
export function isWindowActive(): boolean {
  if (typeof document === "undefined") return true;
  return document.visibilityState === "visible" && document.hasFocus();
}

function sync(): void {
  const next = isWindowActive();
  if (next) delete document.documentElement.dataset.windowInactive;
  else document.documentElement.dataset.windowInactive = "";
  if (next === active) return;
  active = next;
  for (const listener of listeners) listener(active);
}

/** Starts syncing `data-window-inactive` on <html>; safe to call more than once. */
export function trackWindowActivity(): void {
  if (tracked || typeof document === "undefined" || typeof window === "undefined") return;
  tracked = true;
  active = isWindowActive();
  sync();
  document.addEventListener("visibilitychange", sync);
  window.addEventListener("focus", sync);
  window.addEventListener("blur", sync);
}

/** Calls [listener] whenever the window's active state flips; returns the unsubscribe. */
export function onWindowActivity(listener: Listener): () => void {
  trackWindowActivity();
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
