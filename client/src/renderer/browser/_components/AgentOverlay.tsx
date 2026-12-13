// What the operator sees while an agent drives the Browser: a glow around the
// page, the agent's pointer gliding to each target with a ripple at each
// click, the field it types into outlined, and a caption with Stop. Drawn over
// the page in this window, so nothing in the page can see or move it.
import { Play, Square } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import type { BrowserActivity } from "../../../shared/browserControl.ts";
import { l10n } from "../../l10n.ts";
import { Button } from "../../ui/Button.tsx";
import styles from "./AgentOverlay.module.scss";

export function AgentOverlay(props: { activity: BrowserActivity; onStop(): void; onResume(): void; onFit(): void }) {
  const { activity } = props;
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const measure = () => setWidth(el.clientWidth);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // The page's CSS pixels onto this element's. At a device size the page is drawn at its own scale from
  // the top-left, not stretched across the element, so that scale is the mapping.
  const k = activity.viewport
    ? activity.viewportScale
    : activity.viewportWidth > 0 && width > 0
      ? width / activity.viewportWidth
      : 1;
  const { driving, stopped, cursor, focus } = activity;
  const shown = driving || stopped;

  return (
    <div ref={box} className={styles.overlay} data-driving={driving || undefined} aria-hidden={!shown}>
      <div className={styles.glow} />
      {driving && focus && (
        <div className={styles.focus} style={{ left: focus[0] * k, top: focus[1] * k, width: focus[2] * k, height: focus[3] * k }} />
      )}
      {driving && cursor && (
        <div className={styles.cursor} style={{ transform: `translate(${cursor.x * k}px, ${cursor.y * k}px)` }} data-drag={cursor.drag || undefined}>
          {activity.clicks > 0 && <span key={activity.clicks} className={styles.ripple} data-count={activity.clickCount} />}
          <svg width="18" height="22" viewBox="0 0 18 22" aria-hidden>
            <path d="M1.5 1.5 L1.5 17.5 L5.8 13.6 L8.6 20 L11.6 18.7 L8.9 12.4 L14.8 12.4 Z" />
          </svg>
        </div>
      )}
      {activity.viewport && (
        <div className={styles.viewport}>
          <span>{l10n.agentOverlayViewport(activity.viewport)}</span>
          <Button className={styles.action} variant="quiet" onClick={props.onFit}>
            {l10n.agentOverlayFit}
          </Button>
        </div>
      )}
      {shown && (
        <div className={styles.caption} role="status" data-stopped={stopped || undefined}>
          <span className={styles.dot} />
          <span className={styles.text}>
            <strong className={styles.who}>{stopped ? l10n.agentOverlayStopped : l10n.agentOverlayAgent}</strong>
            <span className={styles.doing} title={stopped ? undefined : (activity.label ?? undefined)}>
              {stopped ? l10n.agentOverlayStoppedBody : (activity.label ?? l10n.agentOverlayUsingPage)}
            </span>
          </span>
          <Button
            className={styles.action}
            variant={stopped ? "primary" : "subtle"}
            data-action={stopped ? "agent-continue" : "agent-stop"}
            onClick={stopped ? props.onResume : props.onStop}
          >
            {stopped ? <Play size={12} aria-hidden /> : <Square size={10} aria-hidden fill="currentColor" />}
            {stopped ? l10n.agentOverlayLetItContinue : l10n.agentOverlayStop}
          </Button>
        </div>
      )}
    </div>
  );
}
