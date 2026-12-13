import { Dices } from "lucide-react";
import type { ReactNode } from "react";

import { l10n } from "../../l10n.ts";
import { Button } from "../../ui/Button.tsx";
import { Slider } from "../../ui/Slider.tsx";
import { BODIES, CHEEKS, EYES, GEOMETRY_DIALS, PERSONALITY_DIALS, PROPS, TONES, TOPS, type Dial, type Face as FaceSpec } from "../_lib/face.ts";
import { Face } from "./Face.tsx";
import styles from "./FaceBuilder.module.scss";

const pick = <T,>(all: readonly T[]): T => all[Math.floor(Math.random() * all.length)]!;

/** A face nobody chose: every shape and every dial at random. */
function randomFace(): FaceSpec {
  const dials = Object.fromEntries([...GEOMETRY_DIALS, ...PERSONALITY_DIALS].map((dial) => [dial, Math.round(Math.random() * 100) / 100])) as Record<Dial, number>;
  return { body: pick(BODIES), tone: pick(TONES), eyes: pick(EYES), top: pick(TOPS), cheeks: pick(CHEEKS), prop: pick(PROPS), ...dials };
}

function Row(props: { label: string; children: ReactNode }) {
  return (
    <div className={styles.row}>
      <span className={styles.label}>{props.label}</span>
      <div className={styles.choices}>{props.children}</div>
    </div>
  );
}

/** One choice in a row, drawn as the face would look with it. */
function Choice(props: { name: string; picked: boolean; face: FaceSpec; hue: number; choice: string; onPick: () => void }) {
  return (
    <button className={styles.choice} title={props.name} aria-label={props.name} aria-pressed={props.picked} data-choice={props.choice} onClick={props.onPick}>
      <Face face={props.face} hue={props.hue} size={34} />
    </button>
  );
}

/**
 * The face builder: the body, its shade and the eyes as rows of choices,
 * then a dial for each measure of the eyes and each trait of how it moves.
 */
export function FaceBuilder(props: { face: FaceSpec; hue: number; onChange: (face: FaceSpec) => void }) {
  const { face, hue } = props;
  const set = (change: Partial<FaceSpec>) => props.onChange({ ...face, ...change });
  const dial = (name: Dial) => <Slider key={name} label={l10n.faceDials[name]} value={face[name]} data-dial={name} onChange={(value) => set({ [name]: value })} />;

  return (
    <div className={styles.builder} data-part="face-builder">
      <Row label={l10n.faceBody}>
        {BODIES.map((body) => (
          <Choice key={body} choice={body} name={l10n.faceBodies[body]} picked={face.body === body} face={{ ...face, body, path: undefined }} hue={hue} onPick={() => set({ body, path: undefined })} />
        ))}
      </Row>
      <Row label={l10n.faceTone}>
        {TONES.map((tone) => (
          <Choice key={tone} choice={tone} name={l10n.faceTones[tone]} picked={face.tone === tone} face={{ ...face, tone }} hue={hue} onPick={() => set({ tone })} />
        ))}
      </Row>
      <Row label={l10n.faceEyes}>
        {EYES.map((eyes) => (
          <Choice key={eyes} choice={eyes} name={l10n.faceEyeKinds[eyes]} picked={face.eyes === eyes} face={{ ...face, eyes }} hue={hue} onPick={() => set({ eyes })} />
        ))}
      </Row>
      <Row label={l10n.faceTop}>
        {TOPS.map((top) => (
          <Choice key={top} choice={top} name={l10n.faceTops[top]} picked={face.top === top} face={{ ...face, top }} hue={hue} onPick={() => set({ top })} />
        ))}
      </Row>
      <Row label={l10n.faceCheeks}>
        {CHEEKS.map((cheeks) => (
          <Choice key={cheeks} choice={cheeks} name={l10n.faceCheekKinds[cheeks]} picked={face.cheeks === cheeks} face={{ ...face, cheeks }} hue={hue} onPick={() => set({ cheeks })} />
        ))}
      </Row>
      <Row label={l10n.faceProp}>
        {PROPS.map((prop) => (
          <Choice key={prop} choice={prop} name={l10n.faceProps[prop]} picked={face.prop === prop} face={{ ...face, prop }} hue={hue} onPick={() => set({ prop })} />
        ))}
      </Row>
      <div className={styles.dials}>{GEOMETRY_DIALS.map(dial)}</div>
      <div className={styles.head}>
        <span className={styles.heading}>{l10n.facePersonality}</span>
        <Button variant="quiet" data-action="randomise-face" onClick={() => props.onChange(randomFace())}>
          <Dices size={14} />
          {l10n.faceRandomise}
        </Button>
      </div>
      <div className={styles.dials}>{PERSONALITY_DIALS.map(dial)}</div>
    </div>
  );
}
