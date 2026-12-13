import { l10n } from "../../l10n.ts";
import { HUES } from "../_lib/face.ts";
import styles from "./ColourPicker.module.scss";

/** The eight teammate colours as dots; the picked one is boxed. */
export function ColourPicker(props: { hue: number; onPick: (hue: number) => void }) {
  return (
    <div className={styles.picker} role="radiogroup" aria-label={l10n.teamColour}>
      {HUES.map((colour, hue) => (
        <button
          key={colour}
          className={styles.swatch}
          role="radio"
          aria-checked={hue === props.hue}
          aria-label={l10n.teamColourNumber(hue + 1)}
          data-hue={hue}
          onClick={() => props.onPick(hue)}
        >
          <span className={styles.dot} style={{ background: colour }} />
        </button>
      ))}
    </div>
  );
}
