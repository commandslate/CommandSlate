// Navigation shared between the Sizes canvas's frames: a page loaded or a link
// followed in one frame moves them all. A frame sent somewhere follows until
// its load stops, and what it reports meanwhile (a redirect to a phone site,
// say) is its own, so two frames can never send each other back and forth.
//
// A same-document change (pushState, replaceState, a new hash) is mirrored in
// the others in place, never with a load: a frame told to mirror one, and a
// frame whose load has just stopped, keeps what its own page does with its
// address for [QUIET_MS] (a router tidying the query, say), so frames whose
// pages each rewrite the address their own way cannot chase each other.

/** How long a frame's own same-document changes are its own after a load stops or a change is mirrored in it. */
export const QUIET_MS = 1500;

/** Whether [a] and [b] are the same page: query parameters in any order, a trailing slash or a bare `?`/`#` are not a difference. */
export function sameUrl(a: string, b: string): boolean {
  if (a === b) return true;
  const key = (text: string): string | null => {
    try {
      const url = new URL(text);
      url.searchParams.sort();
      const path = url.pathname.length > 1 ? url.pathname.replace(/\/+$/, "") : url.pathname;
      const query = url.searchParams.toString();
      return `${url.origin}${path}${query ? `?${query}` : ""}${url.hash.length > 1 ? url.hash : ""}`;
    } catch {
      return null;
    }
  };
  const [ka, kb] = [key(a), key(b)];
  return ka !== null && ka === kb;
}

export class NavSync {
  /** Frames loading [url] because another frame went there (or loading their first page): theirs until the load stops. */
  private readonly loading = new Set<string>();
  /** Frames whose own same-document changes are ignored until this time. */
  private readonly quiet = new Map<string, number>();

  constructor(
    /** Where every frame is meant to be. */
    public url: string,
    private readonly now: () => number = Date.now,
  ) {}

  /**
   * The operator or an agent sends every frame to [url]: the frames in [ids]
   * that must go there (every one but [from], the frame already there, if any).
   * [inPage]: the move is a same-document one, which the others mirror in place.
   */
  go(url: string, ids: readonly string[], from?: string, inPage = false): string[] {
    this.url = url;
    const others = ids.filter((id) => id !== from);
    for (const id of others) {
      if (inPage) this.quiet.set(id, this.now() + QUIET_MS);
      else this.loading.add(id);
    }
    return others;
  }

  /**
   * Frame [id] has mounted and is loading the page every frame starts on: where that load lands
   * (a redirect, an app rewriting its address as it boots) is its own, until the load stops.
   */
  opening(id: string): void {
    this.loading.add(id);
  }

  /**
   * Frame [id] has arrived at [url], by a load or ([inPage]) a same-document
   * change. The frames that must follow it, or none: it is loading a page it
   * was sent to (or its first), its page is tidying its own address, or it is
   * where every frame already is.
   */
  arrived(id: string, url: string, ids: readonly string[], inPage = false): string[] {
    if (this.loading.has(id)) return [];
    if (inPage && (this.quiet.get(id) ?? 0) > this.now()) return [];
    if (sameUrl(url, this.url)) return [];
    return this.go(url, ids, id, inPage);
  }

  /** Frame [id]'s load has stopped: what it does from now is its own again, after a moment for its page to settle its address. */
  settled(id: string): void {
    if (this.loading.delete(id)) this.quiet.set(id, this.now() + QUIET_MS);
  }

  /** Frame [id] has gone from the canvas. */
  forget(id: string): void {
    this.loading.delete(id);
    this.quiet.delete(id);
  }

  /**
   * Whether frame [id] is loading a page another frame sent it to (or its first), so what it
   * reports is not the canvas's address. A frame only in its quiet spell is not following.
   */
  isFollowing(id: string): boolean {
    return this.loading.has(id);
  }

  /** Whether frame [id]'s own same-document changes are being ignored for now (just loaded, or a change was just mirrored in it). */
  isQuiet(id: string): boolean {
    return (this.quiet.get(id) ?? 0) > this.now();
  }
}

/** How a same-document change was made: a new history entry, or the current one replaced (a traversal is mirrored as a replace). */
export type InPageKind = "push" | "replace";

/** Where each frame's page notes how its last same-document change was made, from the Navigation API's `navigate` event. */
export const NAV_KIND_MARK = "__csSizesNavKind";

/** The script, run in every frame as its page is ready, that notes [NAV_KIND_MARK]. */
export const navKindScript = `(() => {
  const w = window;
  if (w.${NAV_KIND_MARK} !== undefined || !w.navigation) return;
  w.${NAV_KIND_MARK} = "push";
  w.navigation.addEventListener("navigate", (event) => {
    w.${NAV_KIND_MARK} = event.navigationType === "push" ? "push" : "replace";
  });
})();`;

/** The script that reads [NAV_KIND_MARK] in the frame a same-document change was made in. */
export const readNavKindScript = `window.${NAV_KIND_MARK} || "push"`;

/** The kind a frame's [NAV_KIND_MARK] reports; anything else is a push. */
export const toInPageKind = (value: unknown): InPageKind => (value === "replace" ? "replace" : "push");

/**
 * The script that mirrors a same-document change to [url] in another frame,
 * with no load, made the same way ([kind]) as in the frame it came from: a new
 * hash is set as a hash, anything else goes through `history` and is
 * announced with `popstate`, which a single-page app's router answers. True
 * when the page took it, false when [url] is not on the page's own origin (a
 * frame redirected elsewhere keeps its page).
 */
export const mirrorScript = (url: string, kind: InPageKind = "push"): string => `(() => {
  let to;
  try { to = new URL(${JSON.stringify(url)}, location.href); } catch { return false; }
  if (to.origin !== location.origin) return false;
  if (to.href === location.href) return true;
  if (to.pathname === location.pathname && to.search === location.search) {
    ${kind === "replace" ? "location.replace(to.href);" : "location.hash = to.hash;"}
    return true;
  }
  history.${kind === "replace" ? "replaceState" : "pushState"}(null, "", to.href);
  dispatchEvent(new PopStateEvent("popstate", { state: null }));
  return true;
})();`;

/** The script that reports a frame's scroll as a fraction of how far it can go, and lets another frame's be set. */
export const SCROLL_MARK = "__csSizesScroll";

export const scrollSyncScript = `(() => {
  const w = window;
  if (w.${SCROLL_MARK}) return;
  let quietUntil = 0;
  let queued = false;
  const room = () => Math.max(1, document.documentElement.scrollHeight - w.innerHeight);
  w.addEventListener("scroll", () => {
    if (Date.now() < quietUntil || queued) return;
    queued = true;
    requestAnimationFrame(() => {
      queued = false;
      console.debug("${SCROLL_MARK}", (w.scrollY / room()).toFixed(4));
    });
  }, { passive: true });
  w.${SCROLL_MARK} = (fraction) => {
    quietUntil = Date.now() + 200;
    w.scrollTo({ top: fraction * room(), behavior: "instant" });
  };
})();`;

/** The scroll fraction a frame's console line reports, or null when the line is not one. */
export function readScroll(message: string): number | null {
  const match = new RegExp(`^${SCROLL_MARK} (\\d+(?:\\.\\d+)?)$`).exec(message.trim());
  if (!match) return null;
  const value = Number(match[1]);
  return Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : null;
}

/** The script that scrolls a frame to [fraction] of the way down. */
export const scrollToScript = (fraction: number): string => `window.${SCROLL_MARK} && window.${SCROLL_MARK}(${Math.min(1, Math.max(0, fraction))});`;
