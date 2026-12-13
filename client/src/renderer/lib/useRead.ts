import { useEffect, useState } from "react";

/**
 * The answer to a read, reread when `key` changes. `undefined` while it
 * is being read, `null` when the engine found nothing or refused.
 *
 * With `keep`, a reread leaves the last answer up until the next one lands,
 * so what is shown does not blink; `initial` is shown before the first.
 */
export function useRead<T>(key: string, read: () => Promise<T | null>, options: { keep?: boolean; initial?: T } = {}): T | null | undefined {
  const [answer, setAnswer] = useState<T | null | undefined>(options.initial);
  const keep = options.keep ?? false;
  useEffect(() => {
    let current = true;
    if (!keep) setAnswer(undefined);
    read().then(
      (value) => current && setAnswer(value),
      () => current && setAnswer(null),
    );
    // An answer to a read that is no longer wanted is dropped.
    return () => {
      current = false;
    };
    // `read` is a new function every render; `key` says when the read itself changed.
  }, [key]);
  return answer;
}
