// Settings > Interface > Interface scale. The page is zoomed, and what the page
// does not draw follows it: the window's least width, the title bar's buttons
// on Linux and Windows, and the traffic lights on macOS. macOS draws those at
// one size only, so at any scale but 100% the native ones are hidden and the
// page draws its own (`renderer/shell/TrafficLights.tsx`). In full screen the
// native ones come back, since they live in the bar macOS slides down there.
import { screen, type BrowserWindow } from "electron";

import { CHANNEL, INTERFACE_SCALE, type BridgeEvent, type WindowButton, type WindowFrame } from "../shared/bridge.ts";
import { handle, on, windowOf } from "./handlers.ts";
import { scaleTitleBar } from "./titleBar.ts";

/** The least a window may be: room for the chat alone, about a phone's width. */
export const WINDOW_FLOOR = 360;

type Scaled = {
  scale: number;
  /** The least width the page asked for, in its own pixels. */
  least: number;
};
const windows = new WeakMap<BrowserWindow, Scaled>();

const mac = process.platform === "darwin";

/** A window's scale and least width as last asked for; the first ask starts following its focus and full screen. */
function scaledOf(window: BrowserWindow): Scaled {
  const known = windows.get(window);
  if (known) return known;
  const fresh: Scaled = { scale: 1, least: WINDOW_FLOOR };
  windows.set(window, fresh);
  if (mac) {
    const tell = () => {
      if (window.isDestroyed() || window.webContents.isDestroyed()) return;
      const event: BridgeEvent = { type: "windowFrame", frame: dressFrame(window) };
      window.webContents.send(CHANNEL.event, event);
    };
    window.on("focus", tell);
    window.on("blur", tell);
    window.on("enter-full-screen", tell);
    window.on("leave-full-screen", tell);
    // A page that died draws no lights; the native ones stand in until it loads again and asks.
    window.webContents.on("render-process-gone", () => {
      if (!window.isDestroyed()) window.setWindowButtonVisibility(true);
    });
  }
  return fresh;
}

/** Shows the native traffic lights or leaves them to the page, and says which. */
function dressFrame(window: BrowserWindow): WindowFrame {
  const drawsLights = mac && scaledOf(window).scale !== 1 && !window.isFullScreen();
  if (mac) window.setWindowButtonVisibility(!drawsLights);
  return { drawsLights, focused: window.isFocused() };
}

/** Never more than the screen the window is on; a window already narrower grows to it. */
function applyLeastWidth(window: BrowserWindow): void {
  const { scale, least: asked } = scaledOf(window);
  const bounds = window.getBounds();
  const screenWidth = screen.getDisplayMatching(bounds).workArea.width;
  const least = Math.min(screenWidth, Math.max(WINDOW_FLOOR, Math.round(asked * scale)));
  const [, minHeight] = window.getMinimumSize();
  window.setMinimumSize(least, minHeight);
  if (bounds.width < least && !window.isFullScreen() && !window.isMaximized()) window.setBounds({ ...bounds, width: least });
}

const press: Record<WindowButton, (window: BrowserWindow) => void> = {
  close: (window) => window.close(),
  minimize: (window) => window.minimize(),
  fullScreen: (window) => window.setFullScreen(!window.isFullScreen()),
  zoom: (window) => (window.isMaximized() ? window.unmaximize() : window.maximize()),
};

export function serveInterfaceScale(): void {
  handle(CHANNEL.interfaceScale, (caller, asked: unknown): WindowFrame | null => {
    const window = windowOf(caller);
    if (!window || typeof asked !== "number" || !Number.isFinite(asked)) return null;
    const scale = Math.min(INTERFACE_SCALE.max, Math.max(INTERFACE_SCALE.min, asked));
    scaledOf(window).scale = scale;
    window.webContents.setZoomFactor(scale);
    scaleTitleBar(window, scale);
    applyLeastWidth(window);
    return dressFrame(window);
  });
  // The page asks for the width its docked panels and the chat need, so the
  // window cannot be made so narrow that a panel runs off its edge.
  on(CHANNEL.setMinWidth, (caller, width: unknown) => {
    const window = windowOf(caller);
    if (!window || typeof width !== "number" || !Number.isFinite(width)) return;
    scaledOf(window).least = width;
    applyLeastWidth(window);
  });
  on(CHANNEL.windowButton, (caller, button: unknown) => {
    const window = windowOf(caller);
    if (window && typeof button === "string" && Object.hasOwn(press, button)) press[button as WindowButton](window);
  });
}
