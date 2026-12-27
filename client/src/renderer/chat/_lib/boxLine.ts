// Where the thread's composer box ends, so a composer in the panel beside it
// (a side chat's) can end on the same line. The thread's box sits above its
// strip of repos and chips; the panel's has nothing under it, and would sit lower.
import { useLayoutEffect, useRef, type RefObject } from "react";

/** The thread box's distance from the window's foot, or null with no thread composer on screen. */
let line: number | null = null;
const heard = new Set<() => void>();

function say(next: number | null): void {
  if (next === line) return;
  line = next;
  heard.forEach((hear) => hear());
}

/** Watches [el] and the element holding it, and the window, calling [changed] when any is resized. */
function watch(el: HTMLElement, changed: () => void): () => void {
  const sizes = new ResizeObserver(changed);
  sizes.observe(el);
  if (el.parentElement) sizes.observe(el.parentElement);
  window.addEventListener("resize", changed);
  return () => {
    sizes.disconnect();
    window.removeEventListener("resize", changed);
  };
}

/** The thread's composer box: while [reports], where it ends is told to the panels beside it. */
export function useBoxLine(reports: boolean): RefObject<HTMLDivElement | null> {
  const box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = box.current;
    if (!reports || !el) return;
    const tell = () => say(Math.round(window.innerHeight - el.getBoundingClientRect().bottom));
    tell();
    const stop = watch(el, tell);
    return () => {
      stop();
      say(null);
    };
  }, [reports]);
  return box;
}

/** A panel's composer holder: padded underneath until its box ends where the thread's does. */
export function useFollowBoxLine(): RefObject<HTMLDivElement | null> {
  const holder = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = holder.current;
    if (!el) return;
    const fit = () => {
      const box = el.querySelector<HTMLElement>('[data-part="composer-box"]');
      if (line === null || !box) return void (el.style.paddingBottom = "");
      const padded = Number.parseFloat(el.style.paddingBottom) || 0;
      const own = window.innerHeight - box.getBoundingClientRect().bottom - padded;
      // Never lifted far: a thread box held high by a tall strip is not followed off the panel.
      el.style.paddingBottom = `${Math.min(160, Math.max(0, line - own))}px`;
    };
    fit();
    heard.add(fit);
    const stop = watch(el, fit);
    return () => {
      heard.delete(fit);
      stop();
    };
  }, []);
  return holder;
}
