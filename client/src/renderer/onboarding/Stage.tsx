import type { ReactNode } from "react";

import mark from "./commandslate-mark.png";
import styles from "./Stage.module.scss";

/**
 * A first-run screen on the window's frame: the mark, a centred heading,
 * then one card holding the screen's rows with its foot under a rule, and
 * an optional quiet note below the card. The window drags by the frame.
 */
export function Stage(props: { eyebrow: string; title: string; subtitle: string; foot?: ReactNode; note?: string; children: ReactNode }) {
  return (
    <div className={styles.stage}>
      <div className={styles.column}>
        <img className={styles.mark} src={mark} alt="" width={64} height={64} />
        <div className={styles.eyebrow}>{props.eyebrow}</div>
        <h1 className={styles.title}>{props.title}</h1>
        <p className={styles.subtitle}>{props.subtitle}</p>
        <div className={styles.card}>
          {props.children}
          {props.foot}
        </div>
        {props.note && <p className={styles.note}>{props.note}</p>}
      </div>
    </div>
  );
}

/** The card's foot: a count or note at the left, the buttons that move on at the right. */
export function StageFoot(props: { note?: ReactNode; children: ReactNode }) {
  return (
    <div className={styles.foot}>
      <span className={styles.count}>{props.note}</span>
      {props.children}
    </div>
  );
}

/** Padded room inside the card, for a screen whose content is not rows. */
export function StageBody(props: { children: ReactNode }) {
  return <div className={styles.body}>{props.children}</div>;
}
