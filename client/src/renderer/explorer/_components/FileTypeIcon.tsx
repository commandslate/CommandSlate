import { fileIconFor } from "../_lib/fileIcons.ts";
import styles from "./FileTypeIcon.module.scss";

/** A file's icon, tinted by what kind of file its name says it is. */
export function FileTypeIcon(props: { name: string; size?: number }) {
  const { icon: Icon, tint } = fileIconFor(props.name);
  return <Icon size={props.size ?? 14} className={styles.icon} data-tint={tint} />;
}
