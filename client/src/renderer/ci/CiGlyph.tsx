import type { CiState } from "../../engine/wire.ts";
import { l10n } from "../l10n.ts";
import styles from "./CiGlyph.module.scss";

const SPOKEN: Record<CiState, string> = {
  failed: l10n.ciStateFailed,
  running: l10n.ciStateRunning,
  pending: l10n.ciStatePending,
  passed: l10n.ciStatePassed,
  skipped: l10n.ciStateSkipped,
};

/**
 * The marks on one 16-unit grid, so every state sits the same size and
 * weight: the settled ones solid (a cross, a tick), the open ones a ring (a
 * turning arc, a dashed ring, a slash).
 */
function Mark(props: { state: CiState }) {
  switch (props.state) {
    case "failed":
      return (
        <>
          <circle className={styles.disc} cx="8" cy="8" r="7" />
          <path className={styles.ink} d="M5.75 5.75l4.5 4.5M10.25 5.75l-4.5 4.5" />
        </>
      );
    case "passed":
      return (
        <>
          <circle className={styles.disc} cx="8" cy="8" r="7" />
          <path className={styles.ink} d="M5 8.2l2 2 4-4.2" />
        </>
      );
    case "running":
      return (
        <>
          <circle className={styles.track} cx="8" cy="8" r="6" />
          <circle className={styles.arc} cx="8" cy="8" r="6" />
          <circle className={styles.core} cx="8" cy="8" r="2" />
        </>
      );
    case "pending":
      return <circle className={styles.dashed} cx="8" cy="8" r="6" />;
    case "skipped":
      return (
        <>
          <circle className={styles.ring} cx="8" cy="8" r="6" />
          <path className={styles.ring} d="M4 12l8-8" />
        </>
      );
  }
}

/** A check's state as a mark, where CiDot is too small to tell apart: a cross, a turning arc, a dashed ring, a tick, a slash. */
export function CiGlyph(props: { state: CiState; size?: number }) {
  const size = props.size ?? 14;
  return (
    <svg className={styles.glyph} width={size} height={size} viewBox="0 0 16 16" data-ci={props.state} role="img" aria-label={SPOKEN[props.state]}>
      <Mark state={props.state} />
    </svg>
  );
}
