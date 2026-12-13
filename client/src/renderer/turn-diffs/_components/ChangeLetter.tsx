import { l10n } from "../../l10n.ts";
import type { Change } from "../_lib/patch.ts";
import styles from "./ChangeLetter.module.scss";

/** The letter a change is known by in Source Control, so the two surfaces read alike. */
const LETTER: Record<Change, string> = { added: "A", deleted: "D", renamed: "R", modified: "M" };

/** How a file changed, as a letter with its word on hover: the letter must survive greyscale. */
export function ChangeLetter(props: { change: Change }) {
  return (
    <span className={styles.letter} data-change={props.change} title={l10n.changeWord[props.change]}>
      {LETTER[props.change]}
    </span>
  );
}
