// The part of Electron's <webview> element the browser uses. The page in it
// runs in its own process with no access to this window or to the engine.
export type Webview = HTMLElement & {
  src: string;
  getURL(): string;
  canGoBack(): boolean;
  canGoForward(): boolean;
  goBack(): void;
  goForward(): void;
  reload(): void;
  reloadIgnoringCache(): void;
  openDevTools(): void;
  stop(): void;
  setAudioMuted(muted: boolean): void;
  loadURL(url: string): Promise<void>;
  /** The page's id in the main process, which drives it for an agent; throws until attached. */
  getWebContentsId(): number;
  /** Runs [code] in the page's own world. */
  executeJavaScript(code: string): Promise<unknown>;
};

/**
 * Calls [method] on the page, true if the page took it. Until the webview is
 * attached and its first `dom-ready` has fired, its methods throw at once
 * rather than reject, and a throw in an effect would unmount the whole window.
 */
export function onPage(method: () => Promise<unknown>): boolean {
  try {
    void method().catch(() => undefined);
    return true;
  } catch {
    return false;
  }
}

/** What a load failure carries; -3 is a load the page itself replaced, which is not a failure. */
export type LoadFailure = Event & { errorCode: number; errorDescription: string; isMainFrame: boolean };
export const ABORTED = -3;
