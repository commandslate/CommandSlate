import { Check } from "lucide-react";

import { entryKey, type Entry } from "../_lib/turns.ts";
import { ChangeLetter } from "./ChangeLetter.tsx";
import styles from "./FileList.module.scss";

/** Every changed file in one place; a click unfolds its diff and scrolls to it. */
export function FileList(props: {
  files: Entry[];
  /** Several repos: each path is led by its repo's name. */
  named: boolean;
  viewed: (entry: Entry) => boolean;
  reverted: (entry: Entry) => boolean;
  onJump: (entry: Entry) => void;
}) {
  return (
    <div className={styles.list} data-panel="turn-file-list">
      {props.files.map((entry) => {
        const { repo, file } = entry;
        const viewed = props.viewed(entry);
        return (
          <button key={entryKey(entry)} className={styles.row} data-listed-file={`${repo}/${file.path}`} onClick={() => props.onJump(entry)}>
            <ChangeLetter change={file.change} />
            <span className={styles.path} data-viewed={viewed || undefined} data-reverted={props.reverted(entry) || undefined}>
              {props.named ? `${repo}/${file.path}` : file.path}
            </span>
            {viewed && <Check size={12} className={styles.tick} />}
            {!file.binary && (
              <>
                <span className={styles.removed}>-{file.removed}</span>
                <span className={styles.added}>+{file.added}</span>
              </>
            )}
          </button>
        );
      })}
    </div>
  );
}
