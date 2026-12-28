// A part of the thread list a dragged thread can be let go on. It lights
// while the drag is over it, and only the innermost zone under the pointer
// takes the drop.
import { useRef, useState, type CSSProperties, type DragEvent, type ReactNode } from "react";

import { cx } from "../../ui/cx.ts";
import styles from "./DropZone.module.scss";

/** What a dragged thread row carries: its id. */
export const THREAD_DRAG = "application/x-cs-thread";

export function DropZone(props: {
  zone: string;
  /** Off while nothing it would change is being dragged. */
  active: boolean;
  onDrop: (threadId: string) => void;
  className?: string;
  style?: CSSProperties;
  /** Tints the whole zone while the drag is over it. */
  tint?: boolean;
  children: ReactNode | ((over: boolean) => ReactNode);
}) {
  const [over, setOver] = useState(false);
  // Entering a child fires a leave on the parent: counted, so the light holds.
  const depth = useRef(0);
  const carries = (event: DragEvent) => props.active && event.dataTransfer.types.includes(THREAD_DRAG);
  const lit = over && props.active;
  return (
    <div
      className={cx(props.className, props.tint && lit && styles.tint)}
      style={props.style}
      data-zone={props.zone}
      data-over={lit || undefined}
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
        event.dataTransfer.dropEffect = "move";
      }}
      onDrop={(event) => {
        depth.current = 0;
        setOver(false);
        if (!carries(event)) return;
        event.preventDefault();
        event.stopPropagation();
        props.onDrop(event.dataTransfer.getData(THREAD_DRAG));
      }}
    >
      {typeof props.children === "function" ? props.children(lit) : props.children}
    </div>
  );
}
