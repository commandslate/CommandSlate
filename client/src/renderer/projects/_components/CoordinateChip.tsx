import { Network } from "lucide-react";

import { l10n } from "../../l10n.ts";
import styles from "./CoordinateChip.module.scss";

/** A request that asks for a coordinator in words: "coordinate 6 threads…". */
export function asksToCoordinate(text: string): boolean {
  return /\bcoordinat(e|es|ing|or)\b/i.test(text);
}

/**
 * Whether the new thread is a coordinator, which starts sub-threads nested
 * under it and gathers their work into its own branch.
 */
export function CoordinateChip(props: { on: boolean; onChange: (on: boolean) => void }) {
  return (
    <button
      className={styles.chip}
      aria-pressed={props.on}
      title={l10n.ideaCoordinateWhy}
      data-action="coordinate"
      onClick={() => props.onChange(!props.on)}
    >
      <Network size={13} />
      {l10n.ideaCoordinate}
    </button>
  );
}
