// What the + menu put on the composer, over the box beside the file chips:
// research mode and diagram mode while each is on; a click turns it off.
import { FlaskConical, Workflow, X } from "lucide-react";

import { l10n } from "../../l10n.ts";
import { cx } from "../../ui/cx.ts";
import styles from "./PlusChips.module.scss";

export function PlusChips(props: { research: boolean; onResearchOff: () => void; diagram: boolean; onDiagramOff: () => void }) {
  if (!props.research && !props.diagram) return null;
  return (
    <ul className={styles.chips}>
      {props.research && (
        <li>
          <button className={cx(styles.chip, styles.mode)} title={l10n.plus.researchOn(l10n.plus.researchNoun)} data-chip="research" onClick={props.onResearchOff}>
            <FlaskConical size={13} />
            <span>{l10n.plus.research}</span>
            <X size={12} className={styles.icon} />
          </button>
        </li>
      )}
      {props.diagram && (
        <li>
          <button className={cx(styles.chip, styles.mode)} title={l10n.plus.diagramOn} data-chip="diagram" onClick={props.onDiagramOff}>
            <Workflow size={13} />
            <span>{l10n.plus.diagram}</span>
            <X size={12} className={styles.icon} />
          </button>
        </li>
      )}
    </ul>
  );
}
