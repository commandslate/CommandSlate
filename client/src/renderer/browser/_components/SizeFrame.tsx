import { Pause, X } from "lucide-react";
import type { ReactNode } from "react";

import { l10n } from "../../l10n.ts";
import { IconButton } from "../../ui/IconButton.tsx";
import { LABEL_HEIGHT, type Placed } from "../_lib/sizes.ts";
import styles from "./SizeFrame.module.scss";

/**
 * One page on the Sizes canvas: its label (the size's name and its CSS
 * pixels, and a remove button) over a box exactly that many CSS pixels big,
 * placed where the layout put it. What goes in the box (a webview in the
 * Browser) lays out at the true size; the canvas scales the whole.
 */
export function SizeFrame(props: {
  frame: Placed;
  /** The canvas's zoom, so the label stays readable however far out it is. */
  zoom: number;
  /** Out of view: its page is frozen. */
  paused?: boolean;
  loading?: boolean;
  /** Why the page did not load, when it did not. */
  failure?: string | null;
  /** Absent for the last frame, which stays. */
  onRemove?: () => void;
  children: ReactNode;
}) {
  const { frame, zoom } = props;
  // The label is drawn at screen size whatever the zoom, and kept above the box.
  const labelScale = 1 / Math.max(zoom, 0.05);
  return (
    <div
      className={styles.frame}
      style={{ left: frame.x, top: frame.y - LABEL_HEIGHT, width: frame.width }}
      data-frame={frame.id}
      data-size={frame.size}
      data-paused={props.paused || undefined}
    >
      <div className={styles.labelRow} style={{ height: LABEL_HEIGHT }}>
        <div className={styles.label} style={{ transform: `scale(${labelScale})`, width: `${frame.width / labelScale}px` }}>
          <span className={styles.name} data-loading={props.loading || undefined}>
            {frame.size}
          </span>
          <span className={styles.dims}>
            {frame.width} × {frame.height}
          </span>
          {props.paused && (
            <span className={styles.paused} title={l10n.sizesPaused}>
              <Pause size={11} />
            </span>
          )}
          {props.onRemove && (
            <IconButton className={styles.remove} title={l10n.sizesRemove(frame.size)} aria-label={l10n.sizesRemove(frame.size)} data-action="sizes-remove" onClick={props.onRemove}>
              <X size={12} />
            </IconButton>
          )}
        </div>
      </div>
      <div className={styles.box} style={{ width: frame.width, height: frame.height }}>
        {props.children}
        {props.failure && <div className={styles.failure}>{l10n.sizesFailed(props.failure)}</div>}
      </div>
    </div>
  );
}
