// A whole project (its head and its rows), or the Threads section, as a place a
// dragged thread is let go to move it there (home1). While a thread from another
// space is over it, it is outlined, and a tag on its head's line names where the
// thread goes, or why it cannot move. The tag floats, so nothing under it shifts.
import { useRef, useState, type DragEvent, type ReactNode } from "react";

import { l10n } from "../../l10n.ts";
import { cx } from "../../ui/cx.ts";
import styles from "./MoveDrop.module.scss";

/** What every dragged thread row carries for a move: its id and its space, in the drag's types. */
export const THREAD_MOVE = "application/x-cs-thread-move";

/** The thread being dragged, from which space. */
export type MoveDrag = { threadId: string; workspaceDir: string };

/**
 * Drags a small tag with the thread's title below and right of the pointer, as
 * Finder drags a file, in place of the whole row, which would cover the head it
 * is dragged onto and the tag that names the move.
 */
export function dragTag(event: DragEvent, title: string) {
  const tag = document.createElement("div");
  tag.className = styles.ghost!;
  tag.textContent = title;
  document.body.appendChild(tag);
  event.dataTransfer.setDragImage(tag, -12, -18);
  // The image is taken at once; the element only has to be there for this frame.
  requestAnimationFrame(() => tag.remove());
}

export function MoveDrop(props: {
  /** The space it moves to, and what to call it. */
  to: string;
  name: string;
  /** The drag under way, if any. */
  moving: MoveDrag | null;
  /** Why the dragged thread cannot move, or null when it can. */
  refusal: string | null;
  onMove: (drag: MoveDrag) => void;
  className?: string;
  /** Lights it as if a thread were over it, for its stories. */
  lit?: boolean;
  children: ReactNode;
}) {
  const [over, setOver] = useState(false);
  // Entering a child fires a leave on the parent: counted, so the light holds.
  const depth = useRef(0);
  const { moving } = props;
  const active = moving !== null && moving.workspaceDir !== props.to;
  const carries = (event: DragEvent) => active && event.dataTransfer.types.includes(THREAD_MOVE);
  const lit = props.lit ?? (over && active);
  return (
    <div
      className={cx(props.className, styles.zone, lit && (props.refusal ? styles.refused : styles.lit))}
      data-move-to={props.to}
      data-move-over={lit ? (props.refusal ? "refused" : "move") : undefined}
      onDragEnter={(event) => {
        if (!carries(event)) return;
        depth.current += 1;
        setOver(true);
      }}
      onDragLeave={(event) => {
        if (!carries(event)) return;
        depth.current = Math.max(0, depth.current - 1);
        if (depth.current === 0) setOver(false);
      }}
      onDragOver={(event) => {
        if (!carries(event)) return;
        event.preventDefault();
        event.stopPropagation();
        event.dataTransfer.dropEffect = props.refusal ? "none" : "move";
      }}
      onDrop={(event) => {
        depth.current = 0;
        setOver(false);
        if (!carries(event) || !moving) return;
        event.preventDefault();
        event.stopPropagation();
        if (!props.refusal) props.onMove(moving);
      }}
    >
      {lit && (
        <div className={styles.pin}>
          <div className={styles.label} role="status" title={props.refusal ?? undefined}>
            {props.refusal ?? l10n.projectless.dropHere(props.name)}
          </div>
        </div>
      )}
      {props.children}
    </div>
  );
}
