// The Browser's Sizes canvas: the same page in several real webviews, each
// laid out at a true device size and drawn smaller on a pan-and-zoom canvas.
// Navigation is shared (a page typed, or a link followed in any frame, moves
// them all); scroll is shared when the operator turns it on. A frame out of
// view is frozen. Everything here goes when the canvas is closed.
import { Globe } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";

import { l10n } from "../l10n.ts";
import {
  browserSizesOf,
  changeBrowserSizes,
  clearBrowserData,
  clearBrowserPage,
  copyBrowserScreenshot,
  forgetSizesPage,
  noteBrowserTab,
  noteSizesPage,
  setBrowserPage,
  SIZES_TEST_APP,
  toggleBrowserSizes,
  useStore,
} from "../store.ts";
import { EmptyState } from "../ui/EmptyState.tsx";
import { AddressBar } from "./_components/AddressBar.tsx";
import { SizeFrame } from "./_components/SizeFrame.tsx";
import { SizesCanvas } from "./_components/SizesCanvas.tsx";
import { SizesToolbar } from "./_components/SizesToolbar.tsx";
import { isThreadOwner, toUrl } from "./_lib/address.ts";
import { frameCapFor, frameCapScript } from "./_lib/frameCap.ts";
import { addFrame, boundsOf, fitView, inView, layoutFrames, removeFrame, zoomAt, type Placed, type View } from "./_lib/sizes.ts";
import {
  type InPageKind,
  mirrorScript,
  navKindScript,
  NavSync,
  readNavKindScript,
  readScroll,
  scrollSyncScript,
  scrollToScript,
  toInPageKind,
} from "./_lib/sync.ts";
import type { BrowserTab } from "./_lib/tabs.ts";
import { ABORTED, onPage, type LoadFailure, type Webview } from "./_lib/webview.ts";
import styles from "./Browser.module.scss";

const ZOOM_STEP = 1.25;

type Sizes = NonNullable<ReturnType<typeof browserSizesOf>>;

/** The canvas for [owner], on while the store says so; remade whole when an agent lays out a new set. */
export function SizesView({ owner, tab, sizes }: { owner: string; tab: BrowserTab; sizes: Sizes }) {
  return <SizesCanvasView key={sizes.generation} owner={owner} tab={tab} sizes={sizes} />;
}

function SizesCanvasView({ owner, tab, sizes }: { owner: string; tab: BrowserTab; sizes: Sizes }) {
  const { list, scrollSync, generation } = sizes;
  // Where every frame starts; later moves go through the pages themselves.
  const [start, setStart] = useState(sizes.url);
  const [url, setUrl] = useState(sizes.url);
  const [loading, setLoading] = useState<Record<string, boolean>>({});
  const [failures, setFailures] = useState<Record<string, string | null>>({});
  const [history, setHistory] = useState({ back: false, forward: false });
  const [view, setView] = useState<View>({ x: 32, y: 32, zoom: 0.25 });
  const [screen, setScreen] = useState({ width: 0, height: 0 });
  const pages = useRef(new Map<string, Webview>());
  const sync = useRef(new NavSync(sizes.url));
  const placed = useMemo(() => layoutFrames(list.frames), [list.frames]);
  const ids = list.frames.map((f) => f.id);
  const lead = list.frames[0]?.id;

  // Fitted when the canvas first has a size, and again as frames come and go.
  const fit = (at = screen) => setView(fitView(boundsOf(placed), at.width, at.height));
  useEffect(() => {
    if (screen.width > 0) fit();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- refits on the frame count and the first size only.
  }, [list.frames.length, screen.width > 0]);

  /**
   * Sends [targets] to [to]: each loads it, or ([inPage], a push or a replace) mirrors the
   * same-document change in place. A page not up yet has its own address changed, which it opens
   * when it is; only frames added later start at [start], so no other frame's webview is ever
   * reloaded by it.
   */
  const load = (to: string, targets: string[], inPage: InPageKind | null = null) => {
    setStart(to);
    for (const id of targets) {
      const page = pages.current.get(id);
      if (!page) continue;
      const took = inPage ? onPage(() => page.executeJavaScript(mirrorScript(to, inPage))) : onPage(() => page.loadURL(to));
      if (!took) page.src = to;
    }
  };

  /** Mirrors [from]'s same-document change to [to] in [targets], made the way [from]'s page made it. */
  const mirror = (from: Webview, to: string, targets: string[]) => {
    if (targets.length === 0) return;
    let read: Promise<unknown>;
    try {
      read = from.executeJavaScript(readNavKindScript);
    } catch {
      read = Promise.resolve("push");
    }
    void read.then(toInPageKind, () => "push" as const).then((kind) => load(to, targets, kind));
  };

  const go = (typed: string) => {
    const next = toUrl(typed);
    if (!next) return setFailures((f) => ({ ...f, [lead ?? ""]: l10n.browserBadAddress }));
    setUrl(next);
    setFailures({});
    load(next, sync.current.go(next, ids));
  };

  // A frame arrived somewhere: the others follow it there (in place for a same-document change).
  // The address bar shows the lead frame's page, or a frame that just led; a frame following, or
  // answering a change mirrored in it, does not move it.
  const arrived = (id: string, page: Webview, inPage: boolean) => {
    const at = page.getURL();
    const targets = sync.current.arrived(id, at, ids, inPage);
    if (inPage) mirror(page, at, targets);
    else load(at, targets);
    if (id === lead || targets.length > 0 || (!sync.current.isFollowing(id) && !sync.current.isQuiet(id))) {
      setUrl(at);
      noteBrowserTab(owner, tab.id, { url: at });
    }
    if (id === lead) setHistory({ back: page.canGoBack(), forward: page.canGoForward() });
  };

  // One frame scrolled while scroll is shared: the rest go the same share of the way down.
  const scrolled = (id: string, fraction: number) => {
    for (const [other, page] of pages.current) if (other !== id) onPage(() => page.executeJavaScript(scrollToScript(fraction)));
  };

  // An agent's `open_in_browser` while the canvas is up moves every frame.
  const asked = useStore((s) => (s.browserAsk?.owner === owner && s.browserAsk.tab === tab.id ? s.browserAsk : null));
  const followed = useRef(asked?.seq);
  useEffect(() => {
    if (!asked || followed.current === asked.seq) return;
    followed.current = asked.seq;
    go(asked.url);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- go is this render's; the ask is what moves.
  }, [asked]);

  const leadPage = () => {
    try {
      return lead ? (pages.current.get(lead)?.getWebContentsId() ?? null) : null;
    } catch {
      return null;
    }
  };

  // A thread's other browser tools drive the lead frame while the canvas is up.
  const leadId = useStore((s) => (lead ? s.browserSizesPages[lead]?.page : null));
  useEffect(() => {
    if (!isThreadOwner(owner) || typeof leadId !== "number") return;
    setBrowserPage(leadId, tab.id);
    return () => clearBrowserPage(tab.id);
  }, [owner, tab.id, leadId]);

  const leadLoading = lead ? !!loading[lead] : false;
  const anyLoading = Object.values(loading).some(Boolean);
  const testAppDown = start === SIZES_TEST_APP && lead !== undefined && !!failures[lead];
  return (
    <div className={styles.tab} data-tab={tab.id} data-sizes="on">
      <AddressBar
        url={url}
        loading={anyLoading}
        canGoBack={history.back}
        canGoForward={history.forward}
        onGo={go}
        onBack={() => lead && pages.current.get(lead)?.goBack()}
        onForward={() => lead && pages.current.get(lead)?.goForward()}
        onReload={() => {
          for (const page of pages.current.values()) onPage(async () => (anyLoading ? page.stop() : page.reload()));
        }}
        page={{
          onScreenshot: () => {
            const id = leadPage();
            if (id !== null) void copyBrowserScreenshot(id);
          },
          onHardReload: () => {
            for (const page of pages.current.values()) onPage(async () => page.reloadIgnoringCache());
          },
          onDevTools: () => lead && pages.current.get(lead)?.openDevTools(),
        }}
        sizes={{ on: true, onToggle: () => toggleBrowserSizes(owner) }}
        onClearCookies={() => void clearBrowserData("cookies")}
        onClearCache={() => void clearBrowserData("cache")}
      />
      <SizesToolbar
        zoom={view.zoom}
        count={list.frames.length}
        scrollSync={scrollSync}
        onZoomIn={() => setView(zoomAt(view, ZOOM_STEP, { x: screen.width / 2, y: screen.height / 2 }))}
        onZoomOut={() => setView(zoomAt(view, 1 / ZOOM_STEP, { x: screen.width / 2, y: screen.height / 2 }))}
        onFit={() => fit()}
        onScrollSync={(on) => changeBrowserSizes({ scrollSync: on })}
        onAdd={(size) => {
          const added = addFrame(list, size);
          if ("error" in added) return added.error;
          changeBrowserSizes({ list: added.list });
          return null;
        }}
      />
      <div className={styles.stage}>
        <SizesCanvas view={view} onView={setView} onSize={setScreen}>
          {placed.map((frame) => (
            <SizesPage
              key={frame.id}
              frame={frame}
              start={start}
              generation={generation}
              zoom={view.zoom}
              seen={screen.width === 0 || inView(frame, view, screen.width, screen.height)}
              scrollSync={scrollSync}
              loading={!!loading[frame.id] && (frame.id !== lead || leadLoading)}
              failure={failures[frame.id] ?? null}
              onRemove={list.frames.length > 1 ? () => changeBrowserSizes({ list: removeFrame(list, frame.id) }) : undefined}
              onMount={(page) => {
                if (!page) return void pages.current.delete(frame.id);
                pages.current.set(frame.id, page);
                sync.current.opening(frame.id);
              }}
              onArrived={(page, inPage) => arrived(frame.id, page, inPage)}
              onLoading={(on) => {
                setLoading((l) => ({ ...l, [frame.id]: on }));
                if (!on) sync.current.settled(frame.id);
              }}
              onFailure={(why) => setFailures((f) => ({ ...f, [frame.id]: why }))}
              onScrolled={(fraction) => scrollSync && scrolled(frame.id, fraction)}
              onGone={() => sync.current.forget(frame.id)}
            />
          ))}
        </SizesCanvas>
        {testAppDown && (
          <div className={styles.sizesEmpty}>
            <EmptyState icon={Globe} headline={l10n.sizesEmpty} data-empty="sizes">
              {l10n.sizesEmptyBody}
            </EmptyState>
          </div>
        )}
      </div>
    </div>
  );
}

/** One frame's webview: its events up to the canvas, its frame cap (frozen out of view), and the scroll script while scroll is shared. */
function SizesPage(props: {
  frame: Placed;
  start: string;
  generation: number;
  zoom: number;
  seen: boolean;
  scrollSync: boolean;
  loading: boolean;
  failure: string | null;
  onRemove?: () => void;
  onMount: (page: Webview | null) => void;
  onArrived: (page: Webview, inPage: boolean) => void;
  onLoading: (on: boolean) => void;
  onFailure: (why: string | null) => void;
  onScrolled: (fraction: number) => void;
  onGone: () => void;
}) {
  const ref = useRef<Webview>(null);
  const { frame, generation } = props;
  // The page this frame opens on, kept: a webview whose `src` changes reloads, so later moves go through the page itself.
  const [src] = useState(props.start);
  // The handlers are bound once per page; they call the props as they are now.
  const live = useRef(props);
  live.current = props;

  useEffect(() => {
    const view = ref.current;
    if (!view) return;
    live.current.onMount(view);
    const id = () => {
      try {
        return view.getWebContentsId();
      } catch {
        return null;
      }
    };
    const moved = () => live.current.onArrived(view, false);
    const movedInPage = (event: Event) => {
      if ((event as Event & { isMainFrame?: boolean }).isMainFrame !== false) live.current.onArrived(view, true);
    };
    const started = () => {
      live.current.onLoading(true);
      live.current.onFailure(null);
    };
    const stopped = () => live.current.onLoading(false);
    const ready = () => {
      noteSizesPage(frame.id, generation, id());
      // Notes whether each same-document change is a push or a replace, so the others mirror it the same way.
      onPage(() => view.executeJavaScript(navKindScript));
    };
    const failed = (event: Event) => {
      const { errorCode, errorDescription, isMainFrame } = event as LoadFailure;
      if (!isMainFrame || errorCode === ABORTED) return;
      live.current.onFailure(errorDescription || `error ${errorCode}`);
      noteSizesPage(frame.id, generation, id(), errorDescription || `error ${errorCode}`);
    };
    const said = (event: Event) => {
      const fraction = readScroll(String((event as Event & { message?: string }).message ?? ""));
      if (fraction !== null) live.current.onScrolled(fraction);
    };
    const events: [string, (event: Event) => void][] = [
      ["did-navigate", moved],
      ["did-navigate-in-page", movedInPage],
      ["did-start-loading", started],
      ["did-stop-loading", stopped],
      ["dom-ready", ready],
      ["did-fail-load", failed],
      ["console-message", said],
    ];
    events.forEach(([name, handler]) => view.addEventListener(name, handler));
    return () => {
      events.forEach(([name, handler]) => view.removeEventListener(name, handler));
      live.current.onMount(null);
      live.current.onGone();
      forgetSizesPage(frame.id);
    };
  }, [frame.id, generation]);

  // The frame cap: none while the operator is on the page, the idle rate otherwise, frozen out of view.
  const [hovered, setHovered] = useState(false);
  const cap = frameCapFor(hovered, props.seen);
  useEffect(() => {
    const view = ref.current;
    if (!view) return;
    const apply = () => {
      void onPage(() => view.executeJavaScript(frameCapScript(cap)));
      if (live.current.scrollSync) void onPage(() => view.executeJavaScript(scrollSyncScript));
    };
    apply();
    view.addEventListener("dom-ready", apply);
    return () => view.removeEventListener("dom-ready", apply);
  }, [cap, props.scrollSync]);

  return (
    <SizeFrame frame={frame} zoom={props.zoom} paused={!props.seen} loading={props.loading} failure={props.failure} onRemove={props.onRemove}>
      <webview
        ref={ref}
        src={src}
        partition="persist:browser"
        data-frame-page={frame.id}
        onMouseEnter={() => setHovered(true)}
        onMouseLeave={() => setHovered(false)}
      />
    </SizeFrame>
  );
}
