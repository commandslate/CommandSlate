import type { TeamRole } from "../../../engine/wire.ts";
import { l10n } from "../../l10n.ts";
import { hueColour } from "../_lib/face.ts";
import { roleWords } from "../_lib/draft.ts";
import styles from "./RolePicker.module.scss";

function Card(props: { name: string; blurb: string; colour?: string; picked: boolean; role: string; onPick: () => void }) {
  return (
    <button className={styles.card} aria-pressed={props.picked} data-role={props.role} onClick={props.onPick}>
      <span className={styles.name}>
        {props.colour && <span className={styles.dot} style={{ background: props.colour }} />}
        {props.name}
      </span>
      <span className={styles.blurb}>{props.blurb}</span>
    </button>
  );
}

/** What a new teammate starts from: one of the engine's roles, or a blank page. */
export function RolePicker(props: { roles: TeamRole[]; picked: string | null; onPick: (role: TeamRole | null) => void }) {
  return (
    <div className={styles.picker}>
      {props.roles.map((role) => {
        const words = roleWords(role.key);
        return <Card key={role.key} role={role.key} name={words.name} blurb={words.blurb} colour={hueColour(role.hue)} picked={props.picked === role.key} onPick={() => props.onPick(role)} />;
      })}
      <Card role="custom" name={l10n.teamCustomRole} blurb={l10n.teamCustomBlurb} picked={props.picked === null} onPick={() => props.onPick(null)} />
    </div>
  );
}
