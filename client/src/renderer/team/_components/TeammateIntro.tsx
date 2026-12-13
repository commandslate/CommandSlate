// What a bot's empty chat shows: its face large on a glow of its own colour,
// its name, what its role is for, and the agent and model it runs on.
import type { CSSProperties } from "react";

import type { Teammate } from "../../../engine/wire.ts";
import { l10n } from "../../l10n.ts";
import { roleWords } from "../_lib/draft.ts";
import { hueColour } from "../_lib/face.ts";
import { Face } from "./Face.tsx";
import { MateModel } from "./MateModel.tsx";
import styles from "./TeammateIntro.module.scss";

const FACE_SIZE = 112;

export function TeammateIntro(props: { mate: Teammate }) {
  const { mate } = props;
  const role = mate.role ? roleWords(mate.role) : undefined;
  return (
    <div className={styles.intro} style={{ "--mate": hueColour(mate.hue) } as CSSProperties} data-teammate-intro={mate.id}>
      <div className={styles.stage}>
        <Face face={mate.face} hue={mate.hue} size={FACE_SIZE} state={mate.state} activity={mate.activity} id={mate.id} />
      </div>
      <div className={styles.name}>{mate.name}</div>
      {role && <div className={styles.role}>{role.name}</div>}
      {role?.blurb && <p className={styles.blurb}>{role.blurb}</p>}
      <MateModel mate={mate} pill />
      <p className={styles.hint}>{l10n.teammateIntroHint}</p>
    </div>
  );
}
