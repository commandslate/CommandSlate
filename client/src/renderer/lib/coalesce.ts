/**
 * [run] at most once per [ms]: the first call runs at once, and any calls
 * during the window that follows run it once more when the window ends,
 * which opens another. A burst of events is one run now and one after it,
 * so the last event's change is never missed.
 */
export function coalesce(run: () => void, ms: number): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let pending = false;
  const windowEnds = () => {
    timer = undefined;
    if (!pending) return;
    pending = false;
    run();
    timer = setTimeout(windowEnds, ms);
  };
  return () => {
    if (timer !== undefined) {
      pending = true;
      return;
    }
    run();
    timer = setTimeout(windowEnds, ms);
  };
}
