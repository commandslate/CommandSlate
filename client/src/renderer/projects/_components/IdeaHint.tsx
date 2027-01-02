import { useEffect, useMemo, useRef, useState } from "react";

import styles from "./IdeaBox.module.scss";

/** A hint is typed a letter at a time, held, then erased from the end. */
const TYPE_MS = 45;
const HOLD_MS = 1800;
const ERASE_MS = 20;

/**
 * The empty idea box's placeholder: [text] typed a letter at a time, held,
 * then erased, after which [onDone] asks for the next one. Its first
 * [tagLength] letters are the `@folder`, in the tags' accent. With less
 * motion asked for it stands whole and never ends.
 *
 * Typed from a timer, a letter a tick, so the window draws only when a
 * letter comes or goes and not at all while the hint is held. An animation
 * on each letter, which this once was, restyled all of them on every
 * refresh for as long as the hint stood.
 */
export function IdeaHint(props: { text: string; tagLength: number; onDone: () => void }) {
  const letters = useMemo(() => [...props.text], [props.text]);
  const [still] = useState(() => matchMedia("(prefers-reduced-motion: reduce)").matches);
  const [shown, setShown] = useState(still ? letters.length : 0);
  const onDone = useRef(props.onDone);
  onDone.current = props.onDone;

  useEffect(() => {
    const length = letters.length;
    if (still || length === 0) return;
    let timer = 0;
    const erase = (left: number) => {
      setShown(left);
      if (left === 0) onDone.current();
      else timer = window.setTimeout(() => erase(left - 1), ERASE_MS);
    };
    const type = (count: number) => {
      setShown(count);
      if (count < length) timer = window.setTimeout(() => type(count + 1), TYPE_MS);
      else timer = window.setTimeout(() => erase(length - 1), TYPE_MS + HOLD_MS + ERASE_MS);
    };
    type(1);
    return () => window.clearTimeout(timer);
  }, [letters, still]);

  const tag = Math.min(shown, props.tagLength);
  return (
    <span className={styles.hint}>
      {tag > 0 && <span className={styles.hintTag}>{letters.slice(0, tag).join("")}</span>}
      {letters.slice(tag, shown).join("")}
    </span>
  );
}
