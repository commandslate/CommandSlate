import styles from "./WorkingSpheres.module.scss";

/** The mark of a turn at work: four spheres circling each other like particles, in the theme's accent. */
export function WorkingSpheres(props: { size?: number }) {
  return (
    <span className={styles.spheres} style={{ fontSize: props.size ?? 16 }} aria-hidden>
      <span className={styles.orbit} />
      <span className={styles.orbit} />
      <span className={styles.orbit} />
      <span className={styles.orbit} />
    </span>
  );
}
