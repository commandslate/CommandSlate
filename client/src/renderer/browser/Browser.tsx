// The Browser, a surface of the deck: one page beside the chat, for the dev
// server the agent just started or the docs it cites. The page is an Electron
// <webview>: its own process and its own cookie jar, with no way to reach this
// window or the engine.
import { useEffect, useRef, useState } from "react";

import { l10n } from "../l10n.ts";
import {
  adoptBrowserPage,
  browserChat,
  browserOwner,
  browserSizesOf,
  browserTabsOf,
  closeBrowserSizes,
  getState,
  importBrowserCookies,
  notify,
  pickFiles,
  sendToThread,
  toggleBrowserSizes,
  clearBrowserData,
  clearBrowserPage,
  copyBrowserScreenshot,
  endBrowserPick,
  fitBrowserPage,
  noteBrowserTab,
  setBrowserPage,
  stopBrowserAgent,
  useStore,
} from "../store.ts";
import { runsOf, showRunOutput, showRunTools, useRunTools } from "../run/_lib/runTools.ts";
import { EmptyState } from "../ui/EmptyState.tsx";
import { AddressBar } from "./_components/AddressBar.tsx";
import { AgentOverlay } from "./_components/AgentOverlay.tsx";
import { BlankPage } from "./_components/BlankPage.tsx";
import { ServerList } from "./_components/ServerList.tsx";
import { ServersMenu } from "./_components/ServersMenu.tsx";
import { ADD_SERVER_ASK, fileUrl, isPageFileUrl, isThreadOwner, toUrl } from "./_lib/address.ts";
import { frameCapFor, frameCapScript } from "./_lib/frameCap.ts";
import { pickInto } from "./_lib/pick.ts";
import { activeTab, type BrowserTab } from "./_lib/tabs.ts";
import { ABORTED, onPage, type LoadFailure, type Webview } from "./_lib/webview.ts";
import styles from "./Browser.module.scss";
import { SizesView } from "./SizesView.tsx";

/**
 * One of the deck's Browser pages, [tabId] (the owner's front page with
 * none), remade when the deck beside it changes owner. Each page is a tab
 * of the deck's own.
 */
export function Browser(props: { tabId?: string }) {
  const owner = useStore(browserOwner);
  // The Sizes canvas is one owner's: the deck moving to another owner closes it, frames and all.
  useEffect(() => {
    const sizes = getState().browserSizes;
    if (sizes && sizes.owner !== owner) closeBrowserSizes();
  }, [owner]);
  return <OwnedBrowser key={owner} owner={owner} tabId={props.tabId} />;
}

function OwnedBrowser({ owner, tabId }: { owner: string; tabId?: string }) {
  const set = useStore((s) => browserTabsOf(s, owner));
  const tab = (tabId ? set.tabs.find((t) => t.id === tabId) : undefined) ?? (tabId ? { id: tabId, url: "" } : activeTab(set));
  const front = tab.id === set.active;
  // A deck that names a page its owner no longer has gets it back, empty.
  useEffect(() => {
    if (tabId) adoptBrowserPage(owner, tabId);
  }, [owner, tabId]);
  const sizes = useStore((s) => browserSizesOf(s, owner));
  return (
    <div className={styles.browser}>
      {/* Keyed by the page's id. The Sizes canvas is the front page's; off it, the page opens where the frames were. */}
      {sizes && front ? <SizesView key={tab.id} owner={owner} tab={tab} sizes={sizes} /> : <BrowserPage key={tab.id} owner={owner} tab={tab} front={front} />}
    </div>
  );
}

/** Whether two addresses are one server's: localhost and 127.0.0.1 are the same machine. */
function sameServer(a: string, b: string): boolean {
  try {
    const [x, y] = [new URL(a), new URL(b)];
    const host = (u: URL) => (["127.0.0.1", "[::1]", "0.0.0.0"].includes(u.hostname) ? "localhost" : u.hostname);
    return x.port === y.port && host(x) === host(y);
  } catch {
    return false;
  }
}

/** A page's icon as a data URL, read inside the page: a dev server's http icon is not one this window may load. */
const iconScript = (href: string): string =>
  `fetch(${JSON.stringify(href)}).then((r) => r.ok ? r.blob() : null).then((b) => b && b.size < 262144 ? new Promise((done) => { const f = new FileReader(); f.onload = () => done(f.result); f.onerror = () => done(null); f.readAsDataURL(b); }) : null).catch(() => null)`;

function BrowserPage({ owner, tab, front }: { owner: string; tab: BrowserTab; front: boolean }) {
  const page = useRef<Webview>(null);
  // Only an ask for this tab moves it.
  const asked = useStore((s) => (s.browserAsk?.owner === owner && s.browserAsk.tab === tab.id ? s.browserAsk : null));
  // Where the page starts: the tab's last page, which an ask made before this mounted has set. Later
  // navigation goes through the page itself, never by changing this.
  const [start, setStart] = useState(tab.url);
  // The agent's ask this tab opened with, or has gone to since.
  const followed = useRef(asked?.seq);
  const [url, setUrl] = useState(start);
  const [loading, setLoading] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [history, setHistory] = useState({ back: false, forward: false });

  // The page reports where it is; the address bar, the buttons and the tab's label follow it.
  useEffect(() => {
    const view = page.current;
    if (!view) return;
    const moved = () => {
      setUrl(view.getURL());
      noteBrowserTab(owner, tab.id, { url: view.getURL() });
      setHistory({ back: view.canGoBack(), forward: view.canGoForward() });
    };
    const titled = (event: Event) => noteBrowserTab(owner, tab.id, { title: (event as Event & { title: string }).title });
    // The page's icon for its deck tab: an https one as it is, any other read in the page as a data URL.
    const iconed = (event: Event) => {
      const href = (event as Event & { favicons?: string[] }).favicons?.[0];
      if (!href) return;
      if (href.startsWith("https:") || href.startsWith("data:")) return noteBrowserTab(owner, tab.id, { favicon: href });
      void onPage(() =>
        view.executeJavaScript(iconScript(href)).then((data: unknown) => {
          if (typeof data === "string" && data.startsWith("data:image/")) noteBrowserTab(owner, tab.id, { favicon: data });
        }),
      );
    };
    const started = () => {
      setLoading(true);
      setFailure(null);
    };
    const stopped = () => setLoading(false);
    const failed = (event: Event) => {
      const { errorCode, errorDescription, isMainFrame } = event as LoadFailure;
      if (isMainFrame && errorCode !== ABORTED) setFailure(errorDescription);
    };
    const events: [string, (event: Event) => void][] = [
      ["did-navigate", moved],
      ["did-navigate-in-page", moved],
      ["page-title-updated", titled],
      ["page-favicon-updated", iconed],
      ["did-start-loading", started],
      ["did-stop-loading", stopped],
      ["did-fail-load", failed],
    ];
    events.forEach(([name, handler]) => view.addEventListener(name, handler));
    return () => events.forEach(([name, handler]) => view.removeEventListener(name, handler));
  }, [start, owner, tab.id]);

  const load = (next: string) => {
    setFailure(null);
    setUrl(next);
    // A page not up yet cannot be sent anywhere, so it starts again at the new address.
    const view = page.current;
    if (!view || !onPage(() => view.loadURL(next))) setStart(next);
  };
  const go = (typed: string) => {
    const next = toUrl(typed);
    if (!next) return setFailure(l10n.browserBadAddress);
    load(next);
  };
  // A file from disk is the operator's pick alone: no typed or agent's address reaches `file:`.
  const openFile = async () => {
    const [path] = await pickFiles({ message: l10n.browserOpenFileMessage, prompt: l10n.browserOpenFilePrompt });
    if (!path) return;
    const next = fileUrl(path);
    if (next) load(next);
    else notify("error", [l10n.browserNotAPage]);
  };

  // A new page starts with its sound on.
  const [muted, setMuted] = useState(false);
  const mute = () => {
    try {
      page.current?.setAudioMuted(!muted);
      setMuted(!muted);
    } catch {
      // Not attached yet: nothing to silence.
    }
  };

  // A thread's Browser knows its own thread's servers; any other, those started off any thread.
  const threadId = isThreadOwner(owner) ? (browserChat(owner) ?? undefined) : undefined;
  const groups = useRunTools((s) => s.groups);
  const runs = runsOf(groups, threadId);
  // The dev server behind this page, by the address it printed.
  const server = runs.find((run) => run.url && url && sameServer(run.url, url));
  // What an empty page offers: the servers up now that have printed an address.
  const reachable = runs.filter((run) => run.running && run.url);
  // A thread's Browser asks its agent, in the chat beside it; any other has no agent, so Run Tools opens.
  const addServer = () => {
    if (isThreadOwner(owner) && getState().threadId === browserChat(owner)) void sendToThread(ADD_SERVER_ASK);
    else showRunTools();
  };

  // The operator is on the page while the pointer is over it or its keys are theirs; the cap follows.
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const cap = frameCapFor(hovered || focused);
  useEffect(() => {
    const view = page.current;
    if (!view) return;
    const apply = () => void onPage(() => view.executeJavaScript(frameCapScript(cap)));
    // A page already up takes the new cap now; one still coming up takes it at dom-ready.
    apply();
    // A new document starts uncapped, so each one is capped as it comes up.
    view.addEventListener("dom-ready", apply);
    return () => view.removeEventListener("dom-ready", apply);
  }, [start, cap]);

  // A thread's page is the one an agent's browser tools drive: the store learns which page that is.
  const activity = useStore((s) => s.browserActivity);
  const pageId = () => {
    try {
      return page.current?.getWebContentsId() ?? null;
    } catch {
      // Not attached yet.
      return null;
    }
  };
  // Pointing at the page for the chat, until something is picked, Escape, or the button again.
  const chat = browserChat(owner);
  const [picking, setPicking] = useState(false);
  const pick = async (chatKey: string) => {
    const id = pageId();
    if (id === null) return;
    if (picking) return endBrowserPick(id);
    setPicking(true);
    // Escape is the page's to hear, so its keys go there.
    page.current?.focus();
    await pickInto(chatKey, id);
    setPicking(false);
  };

  // Only the front page answers for the Browser: the one an agent drives.
  useEffect(() => {
    if (!isThreadOwner(owner) || !front) return;
    if (!start) {
      setBrowserPage("empty", tab.id);
      return () => clearBrowserPage(tab.id);
    }
    const view = page.current;
    const attached = () => setBrowserPage(pageId(), tab.id);
    attached();
    // did-attach and did-fail-load too: a first load that fails (a dev server not up yet) may never
    // reach dom-ready, and the agent must still be able to drive the page to try again.
    const events = ["did-attach", "dom-ready", "did-fail-load"] as const;
    for (const name of events) view?.addEventListener(name, attached);
    return () => {
      for (const name of events) view?.removeEventListener(name, attached);
      clearBrowserPage(tab.id);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- pageId reads the ref; the page is remade only with start.
  }, [start, owner, tab.id, front]);

  // An agent's `slatectl browser open` goes where the operator would type it.
  useEffect(() => {
    if (!asked || followed.current === asked.seq) return;
    followed.current = asked.seq;
    // A page file the engine checked opens as it is; anything else is read as a typed address.
    if (asked.file && isPageFileUrl(asked.url)) load(asked.url);
    else go(asked.url);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- go is this render's; the ask is what moves.
  }, [asked]);

  return (
    <div className={styles.tab} data-tab={tab.id}>
      <AddressBar
        url={url}
        loading={loading}
        canGoBack={history.back}
        canGoForward={history.forward}
        onGo={go}
        onBack={() => page.current?.goBack()}
        onForward={() => page.current?.goForward()}
        onReload={() => (loading ? page.current?.stop() : page.current?.reload())}
        page={
          start
            ? {
                onScreenshot: () => {
                  const id = pageId();
                  if (id !== null) void copyBrowserScreenshot(id);
                },
                onHardReload: () => page.current?.reloadIgnoringCache(),
                onDevTools: () => page.current?.openDevTools(),
                muted,
                onMute: mute,
              }
            : undefined
        }
        sizes={{ on: false, onToggle: () => toggleBrowserSizes(owner) }}
        pick={chat ? { on: picking, onToggle: () => void pick(chat) } : undefined}
        servers={<ServersMenu threadId={threadId} onOpen={go} onAdd={addServer} />}
        onOpenFile={() => void openFile()}
        onServerLogs={server ? () => showRunOutput(server.sessionId) : undefined}
        onImportCookies={() => void importBrowserCookies()}
        onClearCookies={() => void clearBrowserData("cookies")}
        onClearCache={() => void clearBrowserData("cache")}
      />
      {failure && <div className={styles.failure}>{failure}</div>}
      {start ? (
        <div className={styles.stage}>
          <webview
            ref={page}
            className={styles.page}
            src={start}
            partition="persist:browser"
            onMouseEnter={() => setHovered(true)}
            onMouseLeave={() => setHovered(false)}
            onFocus={() => setFocused(true)}
            onBlur={() => setFocused(false)}
          />
          {isThreadOwner(owner) && (
            <AgentOverlay
              activity={activity}
              onStop={() => stopBrowserAgent(true)}
              onResume={() => stopBrowserAgent(false)}
              onFit={fitBrowserPage}
            />
          )}
        </div>
      ) : reachable.length > 0 ? (
        <ServerList runs={reachable} onOpen={go} />
      ) : (
        <EmptyState art={<BlankPage />} headline={l10n.browserEmpty} data-empty="browser">
          {l10n.browserEmptyBody}
        </EmptyState>
      )}
    </div>
  );
}
