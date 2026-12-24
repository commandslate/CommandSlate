// A page for the component tests: happy-dom's window as the globals, and a
// layout it does not do itself. Every element stacks its children top to
// bottom; a row (`data-row`) is as tall as [rowHeight] says, a box with a
// style height that tall, anything else as tall as its children. The chat's
// scroller (`scroll`, its class under the test loader) is [viewHeight] tall
// and scrolls, firing `scroll` after a scroll as a browser does.
import { GlobalRegistrator } from "@happy-dom/global-registrator";

import { APP_WINDOW_CAPABILITIES } from "../../shared/bridge.ts";

// A frame has a window only while happy-dom may load frames; the canvas tests post as one.
GlobalRegistrator.register({ url: "http://localhost/", width: 1000, height: 800, settings: { enableIframePageLoading: true } });
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// No main process: a listener is never called, and a request never answered.
// The store reads the bridge as it loads, so it is in place before any import.
const never = () => new Promise<never>(() => {});
Object.assign(window, {
  commandslate: new Proxy(
    {},
    {
      get: (_, name) =>
        String(name) === "capabilities" ? APP_WINDOW_CAPABILITIES : String(name).startsWith("on") ? () => () => {} : String(name) === "pathOf" ? () => "" : never,
    },
  ),
});

export const layout = {
  viewHeight: 600,
  rowHeight: (_key: string): number => 50,
};

const isScroller = (el: Element) => el.classList.contains("scroll");
const scrolled = new WeakMap<Element, number>();

function heightOf(el: Element): number {
  const h = el as HTMLElement;
  if (isScroller(el)) return layout.viewHeight;
  if (h.dataset?.row !== undefined) return layout.rowHeight(h.dataset.row);
  const styled = parseFloat(h.style?.height ?? "");
  if (!Number.isNaN(styled)) return styled;
  return contentHeight(el);
}

function contentHeight(el: Element): number {
  let sum = 0;
  for (const child of Array.from(el.children)) sum += heightOf(child);
  return sum;
}

/** Where [el]'s top is on the page. */
function topOf(el: Element): number {
  const parent = el.parentElement;
  if (!parent) return 0;
  let at = topOf(parent) - (isScroller(parent) ? (scrolled.get(parent) ?? 0) : 0);
  for (const sibling of Array.from(parent.children)) {
    if (sibling === el) break;
    at += heightOf(sibling);
  }
  return at;
}

const maxScroll = (el: Element) => Math.max(0, contentHeight(el) - layout.viewHeight);
const pendingScroll = new WeakSet<Element>();

function scrollTo(el: Element, top: number): void {
  const to = Math.max(0, Math.min(maxScroll(el), top));
  if (to === (scrolled.get(el) ?? 0)) return;
  scrolled.set(el, to);
  if (pendingScroll.has(el)) return;
  pendingScroll.add(el);
  setTimeout(() => {
    pendingScroll.delete(el);
    el.dispatchEvent(new Event("scroll"));
  }, 0);
}

const proto = HTMLElement.prototype;
proto.getBoundingClientRect = function (this: HTMLElement) {
  const top = topOf(this);
  const height = heightOf(this);
  return { top, bottom: top + height, height, left: 0, right: 800, width: 800, x: 0, y: top, toJSON: () => ({}) } as DOMRect;
};
Object.defineProperty(proto, "scrollHeight", { configurable: true, get(this: HTMLElement) { return isScroller(this) ? Math.max(layout.viewHeight, contentHeight(this)) : heightOf(this); } });
Object.defineProperty(proto, "clientHeight", { configurable: true, get(this: HTMLElement) { return heightOf(this); } });
Object.defineProperty(proto, "offsetHeight", { configurable: true, get(this: HTMLElement) { return heightOf(this); } });
Object.defineProperty(proto, "scrollTop", {
  configurable: true,
  get(this: HTMLElement) { return scrolled.get(this) ?? 0; },
  set(this: HTMLElement, top: number) { if (isScroller(this)) scrollTo(this, top); },
});
proto.scrollTo = function (this: HTMLElement, a?: ScrollToOptions | number, b?: number) {
  const top = typeof a === "number" ? (b ?? 0) : (a?.top ?? 0);
  if (isScroller(this)) scrollTo(this, top);
} as HTMLElement["scrollTo"];
proto.scrollIntoView = function () {};

/** Paints nothing: find's highlights, kept so a test can read them. */
class Highlight extends Set<Range> {
  constructor(...ranges: Range[]) {
    super(ranges);
  }
}
const highlights = new Map<string, Highlight>();
Object.defineProperty(globalThis, "Highlight", { configurable: true, writable: true, value: Highlight });
Object.defineProperty(globalThis, "CSS", { configurable: true, writable: true, value: { highlights, supports: () => false, escape: (s: string) => s } });
export { highlights };

/** Tells of an element's height as a browser does: once when it is first observed, the frame after. */
class ResizeObserverOnce {
  #watched = new Set<Element>();
  constructor(private readonly listener: ResizeObserverCallback) {}
  observe(el: Element): void {
    this.#watched.add(el);
    setTimeout(() => {
      if (!this.#watched.has(el) || !el.isConnected) return;
      const blockSize = heightOf(el);
      const entry = { target: el, borderBoxSize: [{ blockSize, inlineSize: 800 }], contentBoxSize: [], devicePixelContentBoxSize: [], contentRect: el.getBoundingClientRect() };
      this.listener([entry as unknown as ResizeObserverEntry], this as unknown as ResizeObserver);
    }, 0);
  }
  unobserve(el: Element): void {
    this.#watched.delete(el);
  }
  disconnect(): void {
    this.#watched.clear();
  }
}
Object.defineProperty(globalThis, "ResizeObserver", { configurable: true, writable: true, value: ResizeObserverOnce });

/** Lets timers, scroll events and effects run. */
export async function settle(ms = 20): Promise<void> {
  const { act } = await import("react");
  for (let i = 0; i < 4; i++) await act(() => new Promise<void>((done) => setTimeout(done, ms / 4)));
}
