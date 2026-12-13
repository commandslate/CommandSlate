import { Loader2 } from "lucide-react";

import styles from "./Spinner.module.scss";

/** A turning ring, in an icon's place while its action is under way. */
export function Spinner(props: { size: number }) {
  return <Loader2 size={props.size} className={styles.spin} />;
}
