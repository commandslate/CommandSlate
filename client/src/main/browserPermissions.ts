// What a site open in the Browser may use without asking. Electron grants
// every permission to every page unless told otherwise, and the Browser has no
// prompt, so a site gets only what cannot watch, locate or reach past its page.
// A page served from this computer is the operator's own work and gets the rest.
import type { Session } from "electron";

const HARMLESS = new Set(["fullscreen", "pointerLock", "clipboard-sanitized-write", "mediaKeySystem", "persistent-storage", "screen-wake-lock", "storage-access", "top-level-storage-access"]);

const LOOPBACK = /^(localhost|.+\.localhost|127\.0\.0\.1|\[::1\])$/;

/** Whether the page at [url] may use [permission]. */
export function browserPermits(permission: string, url: string): boolean {
  return HARMLESS.has(permission) || (URL.canParse(url) && LOOPBACK.test(new URL(url).hostname));
}

/** Holds [session]'s pages to `browserPermits`. */
export function limitBrowserPermissions(session: Session): void {
  session.setPermissionRequestHandler((_, permission, answer, details) => answer(browserPermits(permission, details.requestingUrl)));
  session.setPermissionCheckHandler((_, permission, origin) => browserPermits(permission, origin));
}
