import type { ReactNode } from "react";

import { l10n } from "../../l10n.ts";
import styles from "./PaletteKeys.module.scss";

function Hint(props: { caps: string[]; children: ReactNode }) {
  return (
    <span className={styles.hint}>
      {props.caps.map((cap) => (
        <kbd key={cap} className={styles.cap}>
          {cap}
        </kbd>
      ))}
      {props.children}
    </span>
  );
}

/**
 * The palette's foot: the keys that work on it as it stands. Tab and
 * Shift+Enter show only on a row that answers them, Backspace only on a page
 * under the search.
 */
export function PaletteKeys(props: {
  /** On a page under the search, where Backspace on an empty box goes back. */
  back: boolean;
  /** The selected row has actions behind Tab. */
  actions: boolean;
  /** What Shift+Enter does to the selected row, when it does anything. */
  secondary?: string;
}) {
  const k = l10n.paletteKeys;
  return (
    <div className={styles.keys} data-palette-keys>
      <Hint caps={["↑", "↓"]}>{k.navigate}</Hint>
      <Hint caps={[k.enter]}>{k.select}</Hint>
      {props.secondary && <Hint caps={[k.shift, k.enter]}>{props.secondary}</Hint>}
      {props.actions && <Hint caps={[k.tab]}>{l10n.paletteActions}</Hint>}
      {props.back && <Hint caps={[k.backspace]}>{k.back}</Hint>}
      <Hint caps={[k.esc]}>{k.close}</Hint>
    </div>
  );
}
