import { Pin } from "lucide-react";

import { l10n } from "../../l10n.ts";
import { cx } from "../../ui/cx.ts";
import type { RowWake, SetupState } from "../rowStatus.ts";
import styles from "./RowEnd.module.scss";

/**
 * What a thread row says of itself at the end of its title's line, whatever
 * its layout, the first that applies: a send that did not go, a filled dot
 * while it needs the operator (the loudest thing a row shows), its checkouts
 * still being set up, a send's wake, a green pin while it is pinned. A
 * running turn, or a watch on background work its agent left running
 * (watch1), has its title's shimmer and the Agent state part's spinner
 * instead. Nothing else while it is quiet: the diff and the time worked are
 * parts of the layout.
 */
export function RowEnd(props: { busy: boolean; needsYou?: boolean; wake?: RowWake; setup?: SetupState; pinned?: boolean }) {
  const { wake, setup } = props;
  if (wake === "notSent") return <span className={cx(styles.end, styles.notSent)}>{l10n.wake.notSent}</span>;
  if (props.needsYou) return <i className={styles.needsYou} title={l10n.rowStatusWaiting} data-row-needs-you />;
  if (setup === "queued")
    return (
      <span className={cx(styles.end, styles.setup)} title={l10n.setupQueuedHint} data-row-setup="queued">
        {l10n.setupQueued}
      </span>
    );
  if (setup === "running")
    return (
      <span className={cx(styles.end, styles.setup)} data-row-setup="running">
        {l10n.setupRunning}
      </span>
    );
  if (wake === "waking") return <span className={cx(styles.end, styles.waking)}>{l10n.wake.waking}</span>;
  // A running turn's spinner is the Agent state part, at the row's bottom right by default.
  if (props.busy) return null;
  if (props.pinned)
    return (
      <span className={styles.pinned} title={l10n.groupPinned} aria-label={l10n.groupPinned} data-row-pinned>
        <Pin size={11} />
      </span>
    );
  return null;
}
