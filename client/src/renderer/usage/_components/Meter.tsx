import { level, type MeterFacts } from "../usage.ts";
import styles from "./Meter.module.scss";

/** One limit window: its name, how much is used, and when it resets. */
export function Meter(props: MeterFacts) {
  const { percent } = props;
  return (
    <div className={styles.meter} data-meter={props.label}>
      <div className={styles.line}>
        <span className={styles.label}>{props.label}</span>
        <span className={styles.value}>{props.value}</span>
      </div>
      {percent === undefined ? (
        <div className={styles.track} data-hollow />
      ) : (
        <div className={styles.track} role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(percent)} aria-label={props.label}>
          <div className={styles.fill} data-level={level(percent)} style={{ width: `${Math.max(0, Math.min(percent, 100))}%` }} />
        </div>
      )}
      {props.caption && <div className={styles.caption}>{props.caption}</div>}
    </div>
  );
}
