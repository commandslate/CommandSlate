// The drag handle on the seam between two flush panels. It resizes the panel
// on one side of it and remembers the size; a double click puts the default
// back, and the arrow keys move it for a keyboard. Every seam lights the same
// accent line on hover and holds it through the drag.
import { useState } from "react";

import { panelRoom, resizePanel, useStore, PANEL_LIMITS, type PanelName } from "../store.ts";
import { cx } from "./cx.ts";
import styles from "./Splitter.module.scss";

/** How far a drag from a folded panel's edge strip goes before the panel comes back: far enough to mean it, short enough to need no aim. */
const RESTORE_AFTER = 32;

/**
 * Follows one drag from the window, so it tracks the pointer over any panel
 * and ends on a release, a cancel, a lost window or a move with no button
 * held. [move] gets the pointer's coordinate on [axis] and the drag's end.
 */
export function follow(axis: "x" | "y", move: (at: number, end: () => void) => void, ended: () => void): void {
  const marker = axis === "x" ? "resizing-x" : "resizing-y";
  const end = () => {
    window.removeEventListener("pointermove", onMove);
    window.removeEventListener("pointerup", end);
    window.removeEventListener("pointercancel", end);
    window.removeEventListener("blur", end);
    document.body.classList.remove(marker);
    ended();
  };
  const onMove = (event: PointerEvent) => {
    if (event.buttons === 0) return end();
    move(axis === "x" ? event.clientX : event.clientY, end);
  };
  window.addEventListener("pointermove", onMove);
  window.addEventListener("pointerup", end);
  window.addEventListener("pointercancel", end);
  window.addEventListener("blur", end);
  document.body.classList.add(marker);
}

export function Splitter(props: {
  panel: PanelName;
  /** Which way a drag grows the panel: +1 when dragging right or down does, -1 when left or up does. */
  grows: 1 | -1;
  axis: "x" | "y";
  label: string;
  /** A 1px border line between the two panels; without it the seam has no line and the change of fill marks the edge. */
  seam?: boolean;
  /** The grab band lies over the start of the panel after the seam, its light on that edge, rather than centred on the seam. */
  edge?: boolean;
  /** The panel after the seam is a card under a title row, met with no gap; the light covers the card's edge alone. */
  card?: boolean;
  /** A short hairline on the seam in the title row above the card, so the handle can be seen before a hover. */
  grip?: boolean;
  /** A size of its own within [panel]'s limits, kept by [own.resize]; null from a double click puts the default back. */
  own?: { size: number; resize: (size: number | null) => void };
  /**
   * Folds the panel when a shrinking drag takes the pointer below half its
   * minimum. The drag ends there and the size goes back to where it began,
   * so showing the panel again brings it back as it was.
   */
  fold?: () => void;
}) {
  const shared = useStore((s) => s.sizes[props.panel]);
  const size = props.own?.size ?? shared;
  const limits = PANEL_LIMITS[props.panel];
  // A side panel stops where the chat beside it would lose its floor, or where a flyover would cover the window.
  const room = useStore((s) => (props.panel === "sidebar" || props.panel === "dock" ? panelRoom(s, props.panel) : limits.max));
  const resize = (to: number) => {
    const size = Math.max(limits.min, Math.min(room, to));
    return props.own ? props.own.resize(size) : resizePanel(props.panel, size);
  };
  const [held, setHeld] = useState(false);
  return (
    <div
      className={cx(styles.splitter, styles[props.axis], props.seam && styles.seam, props.edge && styles.edge, props.card && styles.card, held && styles.held)}
      role="separator"
      tabIndex={0}
      aria-label={props.label}
      aria-orientation={props.axis === "x" ? "vertical" : "horizontal"}
      aria-valuenow={size}
      aria-valuemin={limits.min}
      aria-valuemax={Math.max(limits.min, Math.min(limits.max, room))}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        const from = props.axis === "x" ? e.clientX : e.clientY;
        const started = size;
        let last = from;
        setHeld(true);
        follow(
          props.axis,
          (at, end) => {
            // Unclamped, so a seam held at the floor still sees the pointer go on.
            const pointer = started + (at - from) * props.grows;
            const shrinking = (at - last) * props.grows < 0;
            last = at;
            if (props.fold && shrinking && pointer < limits.min / 2) {
              resize(started);
              end();
              props.fold();
              return;
            }
            resize(pointer);
          },
          () => setHeld(false),
        );
      }}
      onDoubleClick={() => (props.own ? props.own.resize(null) : resizePanel(props.panel, limits.initial))}
      onKeyDown={(e) => {
        const forward = props.axis === "x" ? "ArrowRight" : "ArrowDown";
        const back = props.axis === "x" ? "ArrowLeft" : "ArrowUp";
        if (e.key === forward) resize(size + 16 * props.grows);
        if (e.key === back) resize(size - 16 * props.grows);
      }}
    >
      {props.grip && <span className={styles.grip} />}
    </div>
  );
}

/**
 * The seam between two parts that share a split, drawn and lit as a panel's
 * seam is, with sizes kept by its owner. [onDrag] gets how far the pointer
 * has gone since the press, [onEnd] the release; a double click calls
 * [onReset], and the arrow keys move it 16px at a time.
 */
export function SplitSeam(props: {
  axis: "x" | "y";
  label: string;
  onStart: () => void;
  onDrag: (moved: number) => void;
  onEnd: () => void;
  onReset: () => void;
  /** A short pill on the seam, so the handle can be seen before a hover. */
  grip?: boolean;
  /** Where the seam is, for a screen reader: its value and range (a percentage, say). */
  position?: { now: number; min: number; max: number };
}) {
  const [held, setHeld] = useState(false);
  const step = (moved: number) => {
    props.onStart();
    props.onDrag(moved);
    props.onEnd();
  };
  return (
    <div
      className={cx(styles.splitter, styles[props.axis], styles.seam, held && styles.held)}
      role="separator"
      tabIndex={0}
      aria-label={props.label}
      aria-orientation={props.axis === "x" ? "vertical" : "horizontal"}
      aria-valuenow={props.position?.now}
      aria-valuemin={props.position?.min}
      aria-valuemax={props.position?.max}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        const from = props.axis === "x" ? e.clientX : e.clientY;
        setHeld(true);
        props.onStart();
        follow(
          props.axis,
          (at) => props.onDrag(at - from),
          () => {
            setHeld(false);
            props.onEnd();
          },
        );
      }}
      onDoubleClick={props.onReset}
      onKeyDown={(e) => {
        const forward = props.axis === "x" ? "ArrowRight" : "ArrowDown";
        const back = props.axis === "x" ? "ArrowLeft" : "ArrowUp";
        if (e.key === forward) step(16);
        if (e.key === back) step(-16);
      }}
    >
      {props.grip && <span className={styles.pill} />}
    </div>
  );
}

/**
 * The strip over the window's left edge while [panel], the leftmost panel,
 * is folded. A drag from it brings the panel back once it has gone
 * [RESTORE_AFTER] px, at its minimum, and goes on resizing it from there in
 * the same drag; taken back below half the minimum, it folds again.
 */
export function EdgeGrab(props: { panel: PanelName; label: string; unfold: () => void; fold: () => void }) {
  const size = useStore((s) => s.sizes[props.panel]);
  const [held, setHeld] = useState(false);
  return (
    <div
      className={cx(styles.edgeGrab, held && styles.held)}
      role="separator"
      aria-label={props.label}
      aria-orientation="vertical"
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        const { min, max } = PANEL_LIMITS[props.panel];
        const before = size;
        const from = e.clientX;
        // Where the panel came back, and the pointer then; null while still folded.
        let base: { size: number; at: number } | null = null;
        let last = from;
        setHeld(true);
        follow(
          "x",
          (at, end) => {
            const shrinking = at < last;
            last = at;
            if (base === null) {
              const moved = at - from;
              if (moved < RESTORE_AFTER) return;
              base = { size: Math.min(max, Math.max(min, moved)), at };
              resizePanel(props.panel, base.size);
              props.unfold();
              return;
            }
            const pointer = base.size + (at - base.at);
            if (shrinking && pointer < min / 2) {
              resizePanel(props.panel, before);
              end();
              props.fold();
              return;
            }
            resizePanel(props.panel, pointer);
          },
          () => setHeld(false),
        );
      }}
    />
  );
}
