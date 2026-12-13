import { useEffect, useState } from "react";

/**
 * The time, read again each second while [ticking]: a running check's
 * duration counts up between the panel's reads rather than standing still
 * for half a minute. Settled, it holds, and nothing redraws.
 */
export function useNow(ticking: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    setNow(Date.now());
    if (!ticking) return;
    const every = setInterval(() => {
      if (!document.hidden) setNow(Date.now());
    }, 1000);
    return () => clearInterval(every);
  }, [ticking]);
  return now;
}

/** A panel's last word ([said]), cleared a few seconds after it lands unless it is a refusal, which stays until the next try. */
export function useFading<T extends { refused?: boolean }>(said: T | null, clear: () => void, ms = 6000): void {
  useEffect(() => {
    if (!said || said.refused) return;
    const timer = setTimeout(clear, ms);
    return () => clearTimeout(timer);
    // Not on `clear`: a new one each draw would restart the timer.
  }, [said, ms]);
}
