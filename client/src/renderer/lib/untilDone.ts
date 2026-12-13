/**
 * A toast's action run at most once at a time, and never again once it has
 * done its work. A run that fails (answers false, or throws) frees it, so the
 * same action can be tried again rather than doing nothing for good.
 */
export function untilDone(job: () => Promise<boolean>): () => Promise<void> {
  let state: "idle" | "running" | "done" = "idle";
  return async () => {
    if (state !== "idle") return;
    state = "running";
    let done = false;
    try {
      done = await job();
    } finally {
      state = done ? "done" : "idle";
    }
  };
}
