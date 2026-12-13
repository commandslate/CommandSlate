import { useEffect, useRef } from "react";

import { useStore } from "../store.ts";

/**
 * Runs [reread] each time a request is pushed, opened, merged, closed or
 * lands (the store's requestsChanged), not on mount: the deck's Pull requests
 * and Pipelines read again then, rather than at their next tick.
 */
export function useRequestsMoved(reread: () => void): void {
  const changed = useStore((s) => s.requestsChanged);
  const seen = useRef(changed);
  const latest = useRef(reread);
  latest.current = reread;
  useEffect(() => {
    if (seen.current === changed) return;
    seen.current = changed;
    latest.current();
  }, [changed]);
}
