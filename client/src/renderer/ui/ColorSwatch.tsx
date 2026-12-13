import type { CSSProperties, Ref } from "react";

import { l10n } from "../l10n.ts";
import { normalHex, parseHex, textContrast } from "../lib/hexColour.ts";
import { cx } from "./cx.ts";
import styles from "./ColorSwatch.module.scss";

const t = () => l10n.colorSwatch;

/**
 * A colour chip for a hex value, its hex under it and an optional label.
 * With [background], a badge shows "Aa" in the colour on that background and
 * whether the pair meets WCAG AA for text.
 */
export function ColorSwatch(props: {
  color: string;
  label?: string;
  background?: string;
  size?: "small" | "medium" | "large";
  className?: string;
  style?: CSSProperties;
  ref?: Ref<HTMLDivElement>;
}) {
  const hex = normalHex(props.color);
  const fg = parseHex(props.color);
  const bgHex = normalHex(props.background);
  const bg = parseHex(props.background);
  const measured = fg && bg ? textContrast(fg, bg) : null;
  return (
    <div ref={props.ref} className={cx(styles.swatch, styles[props.size ?? "medium"], props.className)} style={props.style}>
      <span
        className={cx(styles.chip, !hex && styles.invalid)}
        style={hex ? { background: hex } : undefined}
        role="img"
        aria-label={hex ? (props.label ? `${props.label} ${hex}` : hex) : t().notAColour}
      />
      <span className={styles.words}>
        {props.label && <span className={styles.label}>{props.label}</span>}
        <span className={styles.hex}>{hex ?? t().notAColour}</span>
        {measured && hex && bgHex && (
          <span className={cx(styles.contrast, measured.pass ? styles.pass : styles.fail)} title={t().contrastTitle(measured.ratio, bgHex, measured.pass)}>
            <span className={styles.sample} style={{ color: hex, background: bgHex }} aria-hidden>
              Aa
            </span>
            {measured.ratio} {measured.pass ? t().pass : t().fail}
          </span>
        )}
      </span>
    </div>
  );
}
