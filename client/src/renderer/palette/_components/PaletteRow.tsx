import { l10n } from "../../l10n.ts";
import { cx } from "../../ui/cx.ts";
import { chordKeys } from "../_lib/chordKeys.ts";
import type { Item, Kind } from "../_lib/rank.ts";
import styles from "./PaletteRow.module.scss";

const KIND: Record<Kind, string> = {
  space: l10n.paletteKindSpace,
  thread: l10n.paletteKindThread,
  teammate: l10n.paletteKindTeammate,
  project: l10n.paletteKindProject,
  surface: l10n.paletteKindView,
  command: l10n.paletteKindCommand,
  message: l10n.paletteKindMessage,
};

/**
 * One thing to jump to or run: its icon, its name and detail, then its state,
 * its shortcut and what kind of thing it is. The kind is a fixed column, so it
 * lines up down the list, and the state or shortcut sits right beside it. A
 * thread's or bot's space (where the sidebar lists several) is a fixed column
 * of its own just before the kind, so the spaces' tiles line up too.
 * Tab opens a row's actions. On a page under the search the rows are of one
 * kind, so `plain` leaves the column out.
 */
export function ItemRow(props: { item: Item; plain?: boolean; selected: boolean; onPick: (shift: boolean) => void; onHover: () => void }) {
  const { item } = props;
  return (
    <div
      className={cx(styles.row, item.destructive && styles.destructive, item.lit && styles.said)}
      role="option"
      aria-selected={props.selected}
      data-item={item.id}
      onClick={(e) => props.onPick(e.shiftKey)}
      onMouseMove={props.onHover}
    >
      <span className={styles.icon}>{item.icon}</span>
      <span className={styles.label}>
        {item.lit ? (
          <>
            {item.label.slice(0, item.lit[0])}
            <mark className={styles.lit}>{item.label.slice(...item.lit)}</mark>
            {item.label.slice(item.lit[1])}
          </>
        ) : (
          item.label
        )}
      </span>
      {/* Takes the slack, so the columns that follow sit at the far right. */}
      <span className={styles.detail}>{item.detail}</span>
      {item.state && (
        <span className={styles.state} data-tone={item.tone ?? "neutral"}>
          {item.state}
        </span>
      )}
      {item.chord && (
        <kbd className={styles.keys} aria-label={item.chord}>
          {chordKeys(item.chord).map((key, i) => (
            <kbd key={i} className={styles.key}>
              {key}
            </kbd>
          ))}
        </kbd>
      )}
      {item.space && (
        <span className={styles.space} title={item.space.label}>
          {item.space.tile}
          <span className={styles.spaceName}>{item.space.label}</span>
        </span>
      )}
      {!props.plain && <span className={styles.kind}>{KIND[item.kind]}</span>}
    </div>
  );
}
