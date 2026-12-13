import { cloneElement, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type MouseEvent, type ReactElement, type ReactNode } from "react";
import { createPortal } from "react-dom";

import styles from "./HoverCard.module.scss";

/** How near a window edge a card may come. */
const EDGE = 8;
/** The gap between what is pointed at and its card. */
const GAP = 8;
/** A pointer resting this long opens the card; passing over does not. */
const OPEN_AFTER = 450;
/** Long enough to cross the gap onto the card without it closing. */
const CLOSE_AFTER = 160;

type Hoverable = { onMouseEnter?: (e: MouseEvent<HTMLElement>) => void; onMouseLeave?: (e: MouseEvent<HTMLElement>) => void; onMouseDown?: (e: MouseEvent<HTMLElement>) => void };

/**
 * A card that opens beside its child while the pointer rests on it, and
 * stays while the pointer is on the card. Mouse only: what it shows is more
 * of what the child already says, so the keyboard loses nothing. The card is
 * built when it opens, so `card` may read what it needs then.
 */
export function HoverCard(props: {
  card: () => ReactNode;
  children: ReactElement<Hoverable>;
  disabled?: boolean;
  /** The side tried first; the other when it has no room. Right by default. */
  side?: "left" | "right";
  /** Overrides the card's 300px width. */
  width?: number;
}) {
  const [at, setAt] = useState<DOMRect | null>(null);
  const [place, setPlace] = useState<CSSProperties>({ visibility: "hidden" });
  const timer = useRef(0);
  const card = useRef<HTMLDivElement>(null);
  const open = at !== null && !props.disabled;

  const later = (ms: number, run: () => void) => {
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(run, ms);
  };
  useEffect(() => () => window.clearTimeout(timer.current), []);

  useLayoutEffect(() => {
    if (!open) return setPlace({ visibility: "hidden" });
    const fit = () => {
      const size = card.current?.getBoundingClientRect();
      if (!size || !at) return;
      // Beside the child, on the side asked for when it has room; never over it.
      const fitsRight = at.right + GAP + size.width + EDGE <= window.innerWidth;
      const fitsLeft = at.left - GAP - size.width >= EDGE;
      const right = props.side === "left" ? !fitsLeft && fitsRight : fitsRight;
      const left = right ? at.right + GAP : at.left - GAP - size.width;
      setPlace({
        left: Math.max(EDGE, left),
        top: Math.max(EDGE, Math.min(at.top, window.innerHeight - EDGE - size.height)),
        maxHeight: window.innerHeight - 2 * EDGE,
      });
    };
    fit();
    const watch = new ResizeObserver(fit);
    if (card.current) watch.observe(card.current);
    return () => watch.disconnect();
  }, [open, at, props.side]);

  const child = props.children;
  return (
    <>
      {cloneElement(child, {
        onMouseEnter: (e: MouseEvent<HTMLElement>) => {
          child.props.onMouseEnter?.(e);
          const rect = e.currentTarget.getBoundingClientRect();
          later(OPEN_AFTER, () => setAt(rect));
        },
        onMouseLeave: (e: MouseEvent<HTMLElement>) => {
          child.props.onMouseLeave?.(e);
          later(CLOSE_AFTER, () => setAt(null));
        },
        // A click is its own answer: the card would cover what it opens.
        onMouseDown: (e: MouseEvent<HTMLElement>) => {
          child.props.onMouseDown?.(e);
          later(0, () => setAt(null));
        },
      })}
      {open &&
        createPortal(
          <div
            className={styles.card}
            style={{ ...place, width: props.width }}
            ref={card}
            data-hover-card
            onMouseEnter={() => window.clearTimeout(timer.current)}
            onMouseLeave={() => later(CLOSE_AFTER, () => setAt(null))}
          >
            {props.card()}
          </div>,
          document.body,
        )}
    </>
  );
}
