// The page's frame cap: none while the operator is on the page, otherwise
// the idle rate, so a WebGL game cannot set the window's redraw rate. A
// <webview> has no frame-rate control of its own, so the cap paces the
// page's requestAnimationFrame callbacks.

const PREVIEW_IDLE_FRAME_RATE = 30;

/** The cap of a page no one can see (a Sizes frame off the canvas's screen): its frames are held until it shows again. */
export const FROZEN = -1;

/** The cap for a page; null is no cap. A page out of sight is [FROZEN]. */
export function frameCapFor(inUse: boolean, seen = true): number | null {
  if (!seen) return FROZEN;
  return inUse ? null : PREVIEW_IDLE_FRAME_RATE;
}

/**
 * The script that puts the page on [fps] (null for none). The first run in
 * a document wraps requestAnimationFrame once; every run after only moves
 * the cap, so a page's callbacks keep their ids and their order.
 */
export function frameCapScript(fps: number | null): string {
  return `(() => {
  const w = window;
  if (!w.__csFrameCap) {
    const native = w.requestAnimationFrame.bind(w);
    const waiting = new Map();
    let nextId = 1;
    let pending = 0;
    let last = 0;
    const run = (now) => {
      pending = 0;
      const fps = w.__csFrameCap.fps;
      // Frozen: the callbacks wait, unrun, until the cap moves again.
      if (fps < 0) return;
      // A frame's worth less a millisecond, so a 60 Hz display meets a 60 cap.
      if (fps > 0 && now - last < 1000 / fps - 1) {
        pending = native(run);
        return;
      }
      last = now;
      const due = [...waiting.values()];
      waiting.clear();
      for (const callback of due) {
        try {
          callback(now);
        } catch (error) {
          setTimeout(() => {
            throw error;
          });
        }
      }
    };
    w.requestAnimationFrame = (callback) => {
      const id = nextId++;
      waiting.set(id, callback);
      if (!pending && w.__csFrameCap.fps >= 0) pending = native(run);
      return id;
    };
    w.cancelAnimationFrame = (id) => {
      waiting.delete(id);
    };
    w.__csFrameCap = { fps: 0, wake: () => { if (waiting.size && !pending) pending = native(run); } };
  }
  w.__csFrameCap.fps = ${fps ?? 0};
  // A page thawed out of a freeze runs what has waited.
  w.__csFrameCap.wake();
})();`;
}
