import { ArrowDown } from "lucide-react";

import { l10n } from "../../l10n.ts";
import styles from "./JumpToLatest.module.scss";

/** Floats over the foot of the timeline when it is scrolled away from the latest message. */
export function JumpToLatest(props: { onClick: () => void }) {
  return (
    <button className={styles.jump} title={l10n.jumpToLatest} data-action="jump-to-latest" onClick={props.onClick}>
      <ArrowDown size={16} />
    </button>
  );
}
