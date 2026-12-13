import type { CiState } from "../../engine/wire.ts";
import { l10n } from "../l10n.ts";
import { cx } from "../ui/cx.ts";
import styles from "./CiDot.module.scss";

const SPOKEN: Record<CiState, string> = {
  failed: l10n.ciSpokenFailed,
  running: l10n.ciSpokenRunning,
  pending: l10n.ciSpokenPending,
  passed: l10n.ciSpokenPassed,
  skipped: l10n.ciSpokenPassed,
};

/** Red failed, blue with a swelling ring while running, a hollow blue ring pending, green passed, grey skipped. */
export function CiDot(props: { state: CiState; small?: boolean }) {
  return <i className={cx(styles.dot, styles[props.state], props.small && styles.small)} role="img" aria-label={SPOKEN[props.state]} title={SPOKEN[props.state]} data-ci={props.state} />;
}
