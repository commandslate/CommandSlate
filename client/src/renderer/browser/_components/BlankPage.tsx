import styles from "./BlankPage.module.scss";

/** The empty Browser's picture: a small window where an address is typed and its page comes in. */
export function BlankPage() {
  return (
    <div className={styles.window} aria-hidden>
      <svg viewBox="0 0 176 112">
        <path className={styles.bar} d="M0 0H176V22H0z" />
        <circle className={styles.reload} cx="13" cy="11" r="3.5" />
        <rect className={styles.field} x="24" y="5" width="140" height="12" rx="6" />
        <rect className={styles.address} x="31" y="9.5" width="62" height="3" rx="1.5" />
        <path className={styles.load} d="M0 21H176V23H0z" />
        <rect className={`${styles.block} ${styles.hero}`} x="14" y="33" width="148" height="30" rx="5" />
        <rect className={styles.block} x="14" y="71" width="44" height="28" rx="5" />
        <rect className={styles.block} x="66" y="71" width="44" height="28" rx="5" />
        <rect className={styles.block} x="118" y="71" width="44" height="28" rx="5" />
      </svg>
    </div>
  );
}
