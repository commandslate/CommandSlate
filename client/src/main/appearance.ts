// The OS's own menus (right-click, edit, tray), dialogs and title bars drawn
// in the app's theme rather than the system's: each window's page says
// whether its deck is dark, and `nativeTheme.themeSource` follows the window
// in front (`appearanceFollow.ts`). Until a page says, the system's stands.
//
// themeSource is app-wide, so it also sets `prefers-color-scheme` for every
// page, the Browser's <webview> pages included: they see the app's theme.
import { app, BrowserWindow, nativeTheme } from "electron";

import { CHANNEL } from "../shared/bridge.ts";
import { appearanceFollow } from "./appearanceFollow.ts";
import { on, windowOf } from "./handlers.ts";

export function serveAppearance(): void {
  const follow = appearanceFollow((source) => {
    nativeTheme.themeSource = source;
  });
  on(CHANNEL.nativeAppearance, (caller, dark: unknown) => {
    const window = windowOf(caller);
    if (!window) return;
    const focused = BrowserWindow.getFocusedWindow();
    follow.report(window.id, dark, !focused || focused.id === window.id);
  });
  app.on("browser-window-focus", (_event, window) => follow.focus(window.id));
  app.on("browser-window-created", (_event, window) => {
    const id = window.id;
    window.once("closed", () => follow.closed(id));
  });
}
