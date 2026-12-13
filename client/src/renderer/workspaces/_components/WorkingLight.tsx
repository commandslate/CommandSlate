import { Dot } from "../../ui/Dot.tsx";
import styles from "./WorkingLight.module.scss";

/** The working light on the corner of a workspace's square; its parent is positioned. */
export function WorkingLight() {
  return (
    <span className={styles.light}>
      <Dot state="working" />
    </span>
  );
}
