import { l10n } from "../../l10n.ts";
import { fileKey } from "../../store.ts";
import type { LineFound } from "../_lib/search.ts";
import styles from "./HitRow.module.scss";

/** A line holding what was typed: its number, then the line with the match lit. */
export function LineHitRow(props: { hit: LineFound; selected: boolean; onPick: () => void; onHover: () => void }) {
  const { hit } = props;
  return (
    <button
      className={styles.row}
      role="option"
      aria-selected={props.selected}
      data-hit={`${fileKey(hit.repo, hit.path)}:${hit.line}`}
      onClick={props.onPick}
      onMouseMove={props.onHover}
    >
      <span className={styles.lineNumber} title={l10n.searchLine(hit.line)}>
        {hit.line}
      </span>
      <span className={styles.line}>
        {hit.text.slice(0, hit.start)}
        <mark className={styles.lit}>{hit.text.slice(hit.start, hit.end)}</mark>
        {hit.text.slice(hit.end)}
      </span>
    </button>
  );
}
