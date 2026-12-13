import styles from "./ChangeCount.module.scss";

/** "+12 −3": lines added and removed, in a diff's colours. A side with nothing is left out. */
export function ChangeCount(props: { added: number; removed: number }) {
  return (
    <span className={styles.count}>
      {props.added > 0 && <span className={styles.added}>+{props.added}</span>}
      {props.removed > 0 && <span className={styles.removed}>−{props.removed}</span>}
    </span>
  );
}
