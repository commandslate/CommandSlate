// The window's title bar on each OS. macOS keeps its traffic lights inset
// over the panels' 38px top row. Linux and Windows do the same with minimize,
// maximize and close at the top right: the stock frame there is a bar the
// app's theme never reaches, over a File/Edit menu bar, over the app's own top
// row, so the top row becomes the title bar and the buttons are drawn on it in
// the theme's ink.
import type { BrowserWindow, BrowserWindowConstructorOptions } from "electron";

import { CHANNEL } from "../shared/bridge.ts";
import { on, windowOf } from "./handlers.ts";

/** The panels' top row, which the buttons are centred on. */
const BAR_HEIGHT = 38;
/** The buttons stand on the bar's own fill, whatever the theme or backdrop. */
const SEE_THROUGH = "#00000000";
/** The ink until the page says its theme's: the default deck's secondary text. */
const FIRST_INK = "#b4babf";

/** Where the app's top row is the title bar and Electron draws the buttons on it. */
const overlaid = process.platform === "linux" || process.platform === "win32";

/** The frame options for a new window. */
export function titleBarOptions(): BrowserWindowConstructorOptions {
  if (process.platform === "darwin") {
    // Centred on the 38pt title bar the panels' top rows share.
    return { titleBarStyle: "hiddenInset", trafficLightPosition: { x: 20, y: 13 } };
  }
  if (overlaid) {
    return {
      titleBarStyle: "hidden",
      titleBarOverlay: { color: SEE_THROUGH, symbolColor: FIRST_INK, height: BAR_HEIGHT },
      // The sidebar's Menu button opens the bar's menus as a popup (`menu.ts`); Alt still shows the bar.
      autoHideMenuBar: true,
    };
  }
  return { titleBarStyle: "default" };
}

/** What each window's buttons were last drawn with; the ink and the scale are told apart, by different asks. */
const drawn = new WeakMap<BrowserWindow, { symbolColor: string; scale: number }>();

function redraw(window: BrowserWindow, change: { symbolColor?: string; scale?: number }): void {
  if (!overlaid) return;
  const next = { symbolColor: FIRST_INK, scale: 1, ...drawn.get(window), ...change };
  try {
    window.setTitleBarOverlay({ color: SEE_THROUGH, symbolColor: next.symbolColor, height: Math.round(BAR_HEIGHT * next.scale) });
    drawn.set(window, next);
  } catch {
    // A colour Electron cannot read keeps the ink it had.
  }
}

/** Keeps the buttons centred on the top row when the page is drawn at [scale]. */
export const scaleTitleBar = (window: BrowserWindow, scale: number): void => redraw(window, { scale });

/** Re-inks a window's buttons when its page changes theme. */
export function serveWindowControls(): void {
  on(CHANNEL.windowControls, (caller, symbolColor: unknown) => {
    const window = windowOf(caller);
    if (window && typeof symbolColor === "string") redraw(window, { symbolColor });
  });
}
