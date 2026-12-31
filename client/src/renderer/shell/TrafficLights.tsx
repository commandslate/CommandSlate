// macOS's close, minimize and full screen buttons, drawn by the page while the
// interface is scaled: the native ones come in one size, so the main process
// hides them then (`main/interfaceScale.ts`). At 100% this draws nothing.
import type { MouseEvent, ReactNode } from "react";

import type { WindowButton } from "../../shared/bridge.ts";
import { l10n } from "../l10n.ts";
import { useWindowFrame } from "../lib/interfaceScale.ts";
import { cx } from "../ui/cx.ts";
import styles from "./TrafficLights.module.scss";

export function TrafficLights() {
  const { drawsLights, focused } = useWindowFrame();
  if (!drawsLights) return null;
  const words = l10n.windowButtons;
  return (
    <div className={cx(styles.lights, !focused && styles.behind)} role="group" aria-label={words.group} data-traffic-lights>
      <Light button="close" className={styles.close} label={words.close}>
        <path d="M4.4 4.4l5.2 5.2M9.6 4.4l-5.2 5.2" />
      </Light>
      <Light button="minimize" className={styles.minimize} label={words.minimize}>
        <path d="M3.6 7h6.8" />
      </Light>
      {/* Option zooms the window to its screen in place of full screen, as on the native button. */}
      <Light button="fullScreen" withOption="zoom" className={styles.fullScreen} label={words.fullScreen}>
        <path className={styles.solid} d="M4.2 8.9V4.8c0-.3.3-.6.6-.6h4.1zM9.8 5.1v4.1c0 .3-.3.6-.6.6H5.1z" />
      </Light>
    </div>
  );
}

function Light(props: { button: WindowButton; withOption?: WindowButton; className: string; label: string; children: ReactNode }) {
  const press = (event: MouseEvent) => window.commandslate.windowButton(event.altKey && props.withOption ? props.withOption : props.button);
  return (
    // Out of the tab order, and never taking the focus from what is being typed in, as the native ones are.
    <button type="button" tabIndex={-1} className={cx(styles.light, props.className)} aria-label={props.label} data-window-button={props.button} onMouseDown={(event) => event.preventDefault()} onClick={press}>
      <svg viewBox="0 0 14 14" aria-hidden="true">
        {props.children}
      </svg>
    </button>
  );
}
