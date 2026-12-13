import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";

import { l10n } from "../../l10n.ts";
import { zoomAt, type View } from "../_lib/sizes.ts";
import styles from "./SizesCanvas.module.scss";

/** How far one notch of ctrl-scroll (or a pinch's step) zooms. */
const WHEEL_ZOOM = 0.01;

/**
 * A pan-and-zoom canvas: what it holds is drawn at canvas pixels through
 * [view] (translated, then scaled from the top-left). Drag the background, or
 * hold space and drag anywhere, to pan; scroll pans; pinch or ctrl-scroll
 * zooms about the pointer. A page inside keeps its own scroll and clicks, so
 * while a pan is on the pages give the pointer up.
 */
export function SizesCanvas(props: {
  view: View;
  onView: (view: View) => void;
  /** The canvas's size on screen, each time it changes. */
  onSize?: (size: { width: number; height: number }) => void;
  children: ReactNode;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [panning, setPanning] = useState(false);
  const [spaceHeld, setSpaceHeld] = useState(false);
  // The handlers below are bound once; they read the view as it is now.
  const live = useRef(props);
  live.current = props;

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const measure = () => live.current.onSize?.({ width: el.clientWidth, height: el.clientHeight });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    // React's wheel handler is passive and cannot keep the window from scrolling or zooming itself.
    const wheel = (event: WheelEvent) => {
      event.preventDefault();
      const { view, onView } = live.current;
      const rect = el.getBoundingClientRect();
      if (event.ctrlKey || event.metaKey) {
        onView(zoomAt(view, Math.exp(-event.deltaY * WHEEL_ZOOM), { x: event.clientX - rect.left, y: event.clientY - rect.top }));
      } else {
        onView({ ...view, x: view.x - event.deltaX, y: view.y - event.deltaY });
      }
    };
    el.addEventListener("wheel", wheel, { passive: false });
    return () => {
      observer.disconnect();
      el.removeEventListener("wheel", wheel);
    };
  }, []);

  // Space held pans from anywhere, unless a field has the keys.
  useEffect(() => {
    const typing = (target: EventTarget | null) => target instanceof HTMLElement && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName));
    const down = (event: KeyboardEvent) => {
      if (event.code !== "Space" || typing(event.target)) return;
      event.preventDefault();
      setSpaceHeld(true);
    };
    const up = (event: KeyboardEvent) => {
      if (event.code === "Space") setSpaceHeld(false);
    };
    const blur = () => setSpaceHeld(false);
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    window.addEventListener("blur", blur);
    return () => {
      window.removeEventListener("keydown", down);
      window.removeEventListener("keyup", up);
      window.removeEventListener("blur", blur);
    };
  }, []);

  const startPan = (event: ReactPointerEvent<HTMLDivElement>) => {
    // Only the background, or anywhere with space held: a frame's own label and page keep the pointer.
    if (event.button !== 0 || (!spaceHeld && event.target !== event.currentTarget && !(event.target as HTMLElement).dataset.canvasWorld)) return;
    const el = event.currentTarget;
    el.setPointerCapture(event.pointerId);
    setPanning(true);
    let last = { x: event.clientX, y: event.clientY };
    const move = (e: PointerEvent) => {
      const { view, onView } = live.current;
      onView({ ...view, x: view.x + e.clientX - last.x, y: view.y + e.clientY - last.y });
      last = { x: e.clientX, y: e.clientY };
    };
    const end = () => {
      setPanning(false);
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", end);
      el.removeEventListener("pointercancel", end);
    };
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", end);
    el.addEventListener("pointercancel", end);
  };

  const { view } = props;
  return (
    <div
      ref={box}
      className={styles.canvas}
      role="application"
      aria-label={l10n.sizesCanvasLabel}
      data-panning={panning || undefined}
      data-space={spaceHeld || undefined}
      data-canvas="sizes"
      onPointerDown={startPan}
    >
      <div className={styles.world} data-canvas-world="true" style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.zoom})` }}>
        {props.children}
      </div>
      {/* With space held, this lies over the pages so the drag reaches the canvas, not a page. */}
      {spaceHeld && (
        <div
          className={styles.grab}
          onPointerDown={(event) => {
            event.stopPropagation();
            startPan(event);
          }}
        />
      )}
    </div>
  );
}
