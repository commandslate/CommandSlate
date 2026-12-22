import { useEffect, useState } from "react";

export function isChristmas(date: Date): boolean {
  return date.getMonth() === 11 && date.getDate() <= 26;
}

/** Refresh an idle chat at the next local greeting change. */
export function useChatDate() {
  const [date, setDate] = useState(() => new Date());
  useEffect(() => {
    let timer: number;
    function refresh() {
      const now = new Date();
      const h = now.getHours();
      setDate(now);
      const next = new Date(now);
      next.setHours(h < 5 ? 5 : h < 12 ? 12 : h < 18 ? 18 : 24, 0, 0, 0);
      timer = window.setTimeout(refresh, next.getTime() - now.getTime());
    }
    refresh();
    return () => window.clearTimeout(timer);
  }, []);
  return date;
}
