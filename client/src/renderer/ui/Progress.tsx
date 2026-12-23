import { cx } from "./cx.ts";
import styles from "./Progress.module.scss";

/** A thin bar; a null fraction runs without a known end. */
export function Progress(props: { fraction: number | null; label?: string }) {
  const { fraction } = props;
  return (
    <div className={styles.bar} role="progressbar" aria-label={props.label} aria-valuenow={fraction === null ? undefined : Math.round(fraction * 100)}>
      <div className={cx(styles.fill, fraction === null && styles.indeterminate)} style={fraction === null ? undefined : { width: `${fraction * 100}%` }} />
    </div>
  );
}
