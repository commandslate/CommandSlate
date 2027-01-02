// The app itself, loaded by main.tsx once a bridge is on `window.commandslate`.
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import "@xterm/xterm/css/xterm.css";
import "./styles/tokens.css";
import "./styles/global.scss";

import { App } from "./App.tsx";
import { diagnostics } from "./diagnostics/diagnostics.ts";
import { ignoreAnimationLoops } from "./lib/animationLoops.ts";
import { startInterfaceScale } from "./lib/interfaceScale.ts";
import { preloadLazyWhenIdle } from "./lib/lazy.tsx";
import { dismissSplash } from "./lib/splash.ts";
import { trackWindowActivity } from "./lib/windowActivity.ts";
import { startUserPlugins } from "./plugins/_lib/userPlugins.ts";
import { startRunTools } from "./run/_lib/runTools.ts";
import { TrafficLights } from "./shell/TrafficLights.tsx";
import { boot, POPPED_WINDOW } from "./store.ts";

/** A reload sooner than this after the last is a loop, and the page is left as it is. */
const RELOAD_GAP_MS = 30_000;
const RELOADED_AT = "cs-uncaught-reload";

// Past ScreenBoundary (App's own hooks, the backdrop) React empties the page: the failure is
// recorded with the component it came from, and the page loads again unless it just did.
function uncaught(error: unknown, info: { componentStack?: string }): void {
  diagnostics.record("app", "The window failed to draw", { error, context: { component: info.componentStack?.trim().split("\n").slice(0, 8).join(" ") } });
  const last = Number(sessionStorage.getItem(RELOADED_AT) ?? 0);
  if (Date.now() - last < RELOAD_GAP_MS) return;
  sessionStorage.setItem(RELOADED_AT, String(Date.now()));
  window.location.reload();
}

trackWindowActivity();
startInterfaceScale();
ignoreAnimationLoops();
createRoot(document.getElementById("root")!, { onUncaughtError: uncaught }).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
// A root of their own, so a window whose app failed to draw can still be closed.
const lights = document.createElement("div");
document.body.append(lights);
createRoot(lights).render(<TrafficLights />);
if (!POPPED_WINDOW) {
  startUserPlugins();
  startRunTools();
}
// The splash covers the window until the first answers are on the page, or could not be had.
void boot().finally(dismissSplash);
if (!POPPED_WINDOW) preloadLazyWhenIdle();
