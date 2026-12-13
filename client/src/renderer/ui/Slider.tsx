import type { CSSProperties } from "react";

import styles from "./Slider.module.scss";

/** A dial, from 0 to 1 unless given its own range and step: a labelled track with a knob. */
export function Slider(props: { label: string; value: number; onChange: (value: number) => void; min?: number; max?: number; step?: number; "data-dial"?: string }) {
  const min = props.min ?? 0;
  const max = props.max ?? 1;
  const filled = max > min ? ((props.value - min) / (max - min)) * 100 : 0;
  return (
    <label className={styles.slider}>
      <span className={styles.label}>{props.label}</span>
      <input
        className={styles.track}
        type="range"
        min={min}
        max={max}
        step={props.step ?? 0.01}
        value={props.value}
        data-dial={props["data-dial"]}
        style={{ "--filled": `${filled}%` } as CSSProperties}
        onChange={(e) => props.onChange(Number(e.target.value))}
      />
    </label>
  );
}
