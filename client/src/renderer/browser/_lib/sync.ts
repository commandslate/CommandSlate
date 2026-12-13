// Navigation shared between the Sizes canvas's frames: a page loaded or a link
// followed in one frame moves them all. A frame sent somewhere follows until
// its load stops, and what it reports meanwhile (a redirect to a phone site,
// say) is its own, so two frames can never send each other back and forth.

export class NavSync {
  /** Frames on their way to [url] because another frame went there. */
  private readonly following = new Set<string>();

  constructor(
    /** Where every frame is meant to be. */
    public url: string,
  ) {}

  /**
   * The operator or an agent sends every frame to [url]: the frames in [ids]
   * that must load it (every one but [from], the frame already there, if any).
   */
  go(url: string, ids: readonly string[], from?: string): string[] {
    this.url = url;
    const others = ids.filter((id) => id !== from);
    for (const id of others) this.following.add(id);
    return others;
  }

  /**
   * Frame [id] has arrived at [url]. The frames that must follow it, or none:
   * it is following, or it is where every frame already is.
   */
  arrived(id: string, url: string, ids: readonly string[]): string[] {
    if (this.following.has(id) || url === this.url) return [];
    return this.go(url, ids, id);
  }

  /** Frame [id]'s load has stopped: what it does from now is its own again. */
  settled(id: string): void {
    this.following.delete(id);
  }

  /** Frame [id] has gone from the canvas. */
  forget(id: string): void {
    this.following.delete(id);
  }

  isFollowing(id: string): boolean {
    return this.following.has(id);
  }
}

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
