import { Check, Moon, Sun } from "lucide-react";

import { l10n } from "../../l10n.ts";
import type { ThemeSide } from "../../lib/theme.ts";
import styles from "./ThemePair.module.scss";

/**
 * One theme to pick, as its two sides: light on the left, dark on the right.
 * Each half wears its own side's theme, so it shows that side's colours, and
 * is the radio that picks it.
 */
export function ThemePair(props: { tile: string; label: string; light: string; dark: string; picked: ThemeSide | null; onPick: (side: ThemeSide) => void }) {
  const names: Record<ThemeSide, string> = { light: l10n.prefs.themeLight, dark: l10n.prefs.themeDark };
  const side = (which: ThemeSide) => (
    <button
      className={styles.side}
      role="radio"
      aria-checked={props.picked === which}
      aria-label={l10n.prefs.themeSide(props.label, names[which])}
      title={names[which]}
      data-theme={props[which]}
      data-theme-tile={props[which]}
      onClick={() => props.onPick(which)}
    >
      <span className={styles.glyph}>{which === "light" ? <Sun size={11} /> : <Moon size={11} />}</span>
      <span className={styles.line} />
      <span className={styles.accent} />
    </button>
  );
  return (
    <div className={styles.pair} data-theme-pair={props.tile} data-picked={props.picked ?? undefined}>
      <span className={styles.sides}>
        {side("light")}
        {side("dark")}
      </span>
      <span className={styles.name}>
        <span>
          {props.label}
          <span className={styles.sublabel}>{props.picked ? names[props.picked] : l10n.prefs.themeLightDark}</span>
        </span>
        {props.picked && <Check size={13} />}
      </span>
    </div>
  );
}
