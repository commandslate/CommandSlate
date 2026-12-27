import { useEffect, useState } from "react";

/** False for a moment after mounting: a card that takes another's place is not answered by the tap meant for the last one. */
export function useArmed(ms = 600): boolean {
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setArmed(true), ms);
    return () => clearTimeout(timer);
  }, [ms]);
  return armed;
}
