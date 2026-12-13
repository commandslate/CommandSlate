// A picture drawn into the chat before it has loaded is 0px high, then its
// own height: its row shrinks, then grows. Decoded first, it takes its
// height at once, and the row changes size once, from its placeholder.

import { useEffect, useState } from "react";

/** True once [url] is decoded and draws at its own size; true at once where nothing can decode. */
export function useDecoded(url: string | undefined): boolean {
  const [done, setDone] = useState<string | undefined>(undefined);
  useEffect(() => {
    if (!url || typeof Image === "undefined") return;
    let live = true;
    const img = new Image();
    img.src = url;
    // A picture that fails still takes its place: the browser draws its broken mark.
    img
      .decode()
      .catch(() => undefined)
      .then(() => live && setDone(url));
    return () => {
      live = false;
    };
  }, [url]);
  return !url || typeof Image === "undefined" || done === url;
}
