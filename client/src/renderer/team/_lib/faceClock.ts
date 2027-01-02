// One clock for every face on screen: a face holds a
// join while it moves, and the clock runs only while someone holds one and
// the window is shown. Each tick only works out the faces' next frames; a
// face re-renders only when its frame looks different.

type Listener = (seconds: number) => void;

const listeners = new Set<Listener>();
let timer: number | undefined;
/** Seconds run before the current stretch, and when that stretch began. */
let banked = 0;
let startedAt: number | null = null;

/** Faces move at 30fps at most, whatever the display's refresh rate. */
const STEP_MS = 1000 / 30;

/** Seconds the clock has run; it stands still while paused. */
export function faceSeconds(): number {
  return banked + (startedAt === null ? 0 : (performance.now() - startedAt) / 1000);
}

function tick() {
  const now = faceSeconds();
  for (const listener of listeners) listener(now);
}

function sync() {
  // Only a focused, shown window animates; one behind others holds still.
  const want = listeners.size > 0 && document.visibilityState === "visible" && document.hasFocus();
  if (want && startedAt === null) {
    startedAt = performance.now();
    // A timer, not requestAnimationFrame: an animation frame callback makes
    // the window produce a frame on every refresh, and with it restyle and
    // relayer whatever else is animating, though a resting face changes
    // only when it blinks or looks round. A tick that changes no face now
    // costs no frame at all.
    timer = window.setInterval(tick, STEP_MS);
  } else if (!want && startedAt !== null) {
    banked = faceSeconds();
    startedAt = null;
    window.clearInterval(timer);
    timer = undefined;
  }
}

document.addEventListener("visibilitychange", sync);
window.addEventListener("focus", sync);
window.addEventListener("blur", sync);

/** Calls [listener] every tick while it is joined; returns the leave. */
export function joinFaceClock(listener: Listener): () => void {
  listeners.add(listener);
  sync();
  return () => {
    listeners.delete(listener);
    sync();
  };
}
