import type { ReactNode } from "react";

import { cx } from "../ui/cx.ts";
import styles from "./Sized.module.scss";

/**
 * A resizable panel's box: the splitter beside it sets its width or height;
 * `fill` takes all the room there is instead. In a window too small for its
 * width it gives way, down to `minWidth`.
 */
export function Sized(props: { width?: number; height?: number; minWidth?: number; fill?: boolean; children: ReactNode }) {
  return (
    <div className={cx(styles.sized, props.fill && styles.fill)} style={{ width: props.width, height: props.height, minWidth: props.minWidth }}>
      {props.children}
    </div>
  );
}
