// Run by main.tsx before the app is loaded, so before anything reads `window.commandslate`:
// in an app window the preload has put the bridge there; in a browser tab on
// the gateway nothing has, and the web bridge (webBridge.ts) takes its place.
import { setLocalAddress } from "./lib/backdrops.ts";
import { browserNotify, createWebBridge, takeToken, type WebSocketLike } from "./webBridge.ts";

if (typeof window !== "undefined" && !window.commandslate) {
  const token = takeToken(location, sessionStorage, (url) => history.replaceState(null, "", url));
  window.commandslate = createWebBridge({
    origin: location.origin,
    token,
    // The DOM's handlers take its own event types; the bridge reads only `data` and `code` off them.
    connect: (url, protocols) => new WebSocket(url, protocols) as unknown as WebSocketLike,
    focused: () => document.hasFocus(),
    notify: browserNotify,
  });
  document.documentElement.dataset.browserTab = "";
  const bridge = window.commandslate;
  setLocalAddress((address) => bridge.localUrl(address));
}
