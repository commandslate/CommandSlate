import styles from "./PriorityMark.module.scss";

/** A priority from 1 (urgent) to 4 (low): a filled square for urgent, three bars for the rest, and a gap for none. [name] is its tooltip. */
export function PriorityMark(props: { priority: number | undefined; name?: string }) {
  const priority = props.priority ?? 0;
  if (priority === 1) {
    return (
      <span className={styles.urgent} title={props.name}>
        !
      </span>
    );
  }
  if (priority < 1 || priority > 4) return <span className={styles.mark} title={props.name} />;
  // High fills three bars, medium two, low one.
  const filled = 5 - priority;
  return (
    <span className={styles.mark} title={props.name}>
      {[0, 1, 2].map((bar) => (
        <i key={bar} className={styles.bar} data-on={bar < filled} style={{ height: 5 + bar * 3.5 }} />
      ))}
    </span>
  );
}
