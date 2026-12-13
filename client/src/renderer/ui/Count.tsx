import styles from "./Count.module.scss";

/** How many of something, as a small chip beside its label; past `max` it reads `max+`. */
export function Count(props: { value: number; max?: number }) {
  return <span className={styles.count}>{props.max !== undefined && props.value > props.max ? `${props.max}+` : props.value}</span>;
}
