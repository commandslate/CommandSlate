import type { ReactNode } from "react";

import type { CiState } from "../../engine/wire.ts";
import styles from "./CiHead.module.scss";

/** One count the meter draws: its state colours its segment, and its label is spoken and shown on hover. */
export type CiCount = { tone: CiState | "neutral"; count: number; label: string };

/** The head's roll-up, where it carries one (Checks): how the checks stand as a whole. */
export type CiOverview = {
  tone: CiState | "neutral";
  /** The state's glyph, in a tile tinted by [tone]. */
  icon: ReactNode;
  headline: string;
  detail?: string;
};

/**
 * The head Checks and Pull requests share. Without an [overview] it is a
 * hairline meter along the panel's top in proportion to the counts (named on
 * hover and to a screen reader), then what acts on every failure at once and
 * the reread. With one it is the roll-up: the state's tile, a headline and
 * its detail, the actions, then a segmented bar of the counts and a legend of
 * each count. A `neutral` count is named but not drawn.
 */
export function CiHead(props: {
  counts: CiCount[];
  /** At the right: the reread. */
  actions?: ReactNode;
  /** What acts on every failure at once: at the left, or beside the reread under an overview. */
  bulk?: ReactNode;
  /** False leaves the hairline meter out. */
  meter?: boolean;
  overview?: CiOverview;
  "data-head"?: string;
}) {
  const shown = props.counts.filter((c) => c.count > 0);
  const metered = shown.filter((c) => c.tone !== "neutral");
  const said = shown.map((c) => c.label).join(", ");
  const segments = metered.map((c) => <i key={c.tone} className={styles.segment} data-tone={c.tone} data-count={c.count} style={{ flexGrow: c.count }} />);

  if (props.overview) {
    const o = props.overview;
    return (
      <header className={styles.overview} data-ci-head={props["data-head"]} data-ci-overall={o.tone}>
        <div className={styles.top} data-tone={o.tone}>
          <span className={styles.badge} aria-hidden>
            {o.icon}
          </span>
          <div className={styles.titles}>
            <span className={styles.headline}>{o.headline}</span>
            {o.detail && <span className={styles.detail}>{o.detail}</span>}
          </div>
          <div className={styles.tools}>
            {props.bulk}
            {props.actions}
          </div>
        </div>
        {metered.length > 0 && (
          <>
            <div className={styles.bar} role="img" aria-label={said} title={said || undefined}>
              {segments}
            </div>
            <ul className={styles.legend} aria-hidden>
              {metered.map((c) => (
                <li key={c.tone} data-tone={c.tone}>
                  <i className={styles.swatch} />
                  {c.label}
                </li>
              ))}
            </ul>
          </>
        )}
      </header>
    );
  }

  return (
    <header className={styles.head} data-ci-head={props["data-head"]}>
      {props.meter !== false && (
        <div className={styles.meter} role="img" aria-label={said} title={said || undefined}>
          {segments}
        </div>
      )}
      {/* No empty band: the row only when it has something to hold. */}
      {(props.bulk || props.actions) && (
        <div className={styles.row}>
          <div className={styles.bulk}>{props.bulk}</div>
          {props.actions}
        </div>
      )}
    </header>
  );
}
