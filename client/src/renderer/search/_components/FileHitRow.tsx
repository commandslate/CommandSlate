import { FileTypeIcon } from "../../explorer/_components/FileTypeIcon.tsx";
import { leaf } from "../../lib/paths.ts";
import { fileKey } from "../../store.ts";
import styles from "./HitRow.module.scss";

/** A file found by its name, or opened lately: its name, then the folder it is in. */
export function FileHitRow(props: { repo: string; path: string; showRepo: boolean; selected: boolean; onPick: () => void; onHover: () => void }) {
  const name = leaf(props.path);
  const folder = props.path.slice(0, -name.length - 1);
  // With several repos the folder is led by the repo it is in.
  const detail = props.showRepo ? fileKey(props.repo, folder) : folder;
  return (
    <button className={styles.row} role="option" aria-selected={props.selected} data-hit={fileKey(props.repo, props.path)} onClick={props.onPick} onMouseMove={props.onHover}>
      <FileTypeIcon name={name} />
      <span className={styles.name}>{name}</span>
      {detail && <span className={styles.detail}>{detail}</span>}
    </button>
  );
}
