// The sidebar's spaces move between the top and Your spaces with the View
// Transitions API: each space's block wears a view-transition-name of its
// own, so the browser animates it from where it was to where it lands, and
// the timing lives in CSS (Sidebar.module.scss). JS only marks the moment:
// the change runs inside startViewTransition, rendered at once with flushSync
// so the snapshot after it is the new layout. Without the API (or with
// reduced motion) the change simply happens. Chromium 111+, so every
// Electron this app ships on.
import { flushSync } from "react-dom";

/** Runs [change] as one animated step of the space list. */
export function spaceTransition(change: () => void): void {
  const start = typeof document !== "undefined" ? document.startViewTransition?.bind(document) : undefined;
  if (!start || matchMedia("(prefers-reduced-motion: reduce)").matches) return change();
  const step = start(() => flushSync(change));
  // A skipped animation (another one started, or two sidebars drawn at once, as a story does) still makes the change.
  step.ready.catch(() => undefined);
  step.finished.catch(() => undefined);
}

/** A space's view-transition-name: a valid ident from its folder, the same wherever the space is drawn. */
export function spaceTransitionName(workspaceDir: string): string {
  let hash = 0;
  for (const char of workspaceDir) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return `cs-space-${hash.toString(36)}`;
}
