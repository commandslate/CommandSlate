// One clock for every face on screen: a face holds a
// join while it moves, and the clock runs only while someone holds one and
// the window is shown. Each tick only works out the faces' next frames; a
// face re-renders only when its frame looks different.

type Listener = (seconds: number) => void;

const listeners = new Set<Listener>();
let frame = 0;
/** Seconds run before the current stretch, and when that stretch began. */
let banked = 0;
let startedAt: number | null = null;
let lastTickAt = 0;

/** Cap face updates to 30fps so 120Hz displays do not run 4x the React work. */
const MIN_STEP_MS = 1000 / 30;

/** Seconds the clock has run; it stands still while paused. */
export function faceSeconds(): number {
  return banked + (startedAt === null ? 0 : (performance.now() - startedAt) / 1000);
}

function tick(ts: number) {
  frame = requestAnimationFrame(tick);
  if (lastTickAt !== 0 && ts - lastTickAt < MIN_STEP_MS) return;
  lastTickAt = ts;
  const now = faceSeconds();
  for (const listener of listeners) listener(now);
}

function sync() {
  // Only a focused, shown window animates; one behind others holds still.
  const want = listeners.size > 0 && document.visibilityState === "visible" && document.hasFocus();
  if (want && startedAt === null) {
    startedAt = performance.now();
    lastTickAt = 0;
    frame = requestAnimationFrame(tick);
  } else if (!want && startedAt !== null) {
    banked = faceSeconds();
    startedAt = null;
    lastTickAt = 0;
    cancelAnimationFrame(frame);
  }
}

document.addEventListener("visibilitychange", sync);
window.addEventListener("focus", sync);
window.addEventListener("blur", sync);

/** Calls [listener] every frame while it is joined; returns the leave. */
export function joinFaceClock(listener: Listener): () => void {
  listeners.add(listener);
  sync();
  return () => {
    listeners.delete(listener);
    sync();
  };
}
