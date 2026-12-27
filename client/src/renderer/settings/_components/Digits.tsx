import styles from "./EnvironmentsSection.module.scss";

/** Six digits as two groups of three, the way they are read aloud. */
const spaced = (digits: string) => `${digits.slice(0, 3)} ${digits.slice(3)}`;

/** The number two screens compare, one tile per digit, big enough to read across a desk. */
export function Digits(props: { value: string }) {
  return (
    <span className={styles.digits} role="img" aria-label={spaced(props.value)} data-digits={props.value}>
      {[...props.value].map((digit, at) => (
        <span key={at} className={styles.digit} aria-hidden>
          {digit}
        </span>
      ))}
    </span>
  );
}
