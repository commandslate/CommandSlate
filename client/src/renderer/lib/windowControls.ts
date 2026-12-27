// On Linux and Windows the window's minimize, maximize and close are drawn by Electron
// over the title bar's top right (`main/titleBar.ts`), in an ink it cannot
// read from the page. This hands it the deck's secondary text colour, as the
// title bar's own buttons are inked, and again whenever the deck changes.
import { useEffect } from "react";

import { useStore } from "../store.ts";

/** The deck's `--cs-text-secondary`, resolved to `rgb(...)` by the page. */
function ink(): string {
  const probe = document.createElement("span");
  probe.style.color = "var(--cs-text-secondary)";
  probe.style.display = "none";
  document.body.append(probe);
  const color = getComputedStyle(probe).color;
  probe.remove();
  return color;
}

export function useWindowControlsInk(): void {
  const overlaid = useStore((s) => s.machine?.platform === "linux" || s.machine?.platform === "win32");
  useEffect(() => {
    if (!overlaid) return;
    let sent = "";
    const send = () => {
      const color = ink();
      if (!color || color === sent) return;
      sent = color;
      window.commandslate.windowControls(color);
    };
    send();
    // The deck lands on <html> as attributes, and a custom theme as its inline style.
    const watch = new MutationObserver(send);
    watch.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme", "data-vision", "style"] });
    return () => watch.disconnect();
  }, [overlaid]);
}
