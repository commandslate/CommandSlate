import { RotateCcw } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { l10n } from "../../l10n.ts";
import { Button } from "../../ui/Button.tsx";
import { TextArea } from "../../ui/TextArea.tsx";
import styles from "./PromptSetting.module.scss";
import { ChangedDot, useSearchMark } from "./SettingRow.tsx";

/** How long typing rests before the prompt is saved. */
const PROMPT_REST_MS = 600;

/** Whether [text] is the operator's own prompt; an empty box is the built-in one. */
const own = (text: string, builtIn: string) => text.trim() !== "" && text.trim() !== builtIn.trim();

/**
 * A prompt the operator may rewrite, shown filled with the built-in one.
 * Text equal to the built-in prompt is stored as nothing, so an untouched
 * workspace keeps following it as it changes. The box is seeded when the
 * workspace's values arrive and saves as typing rests; saves never flow
 * back into it, and leaving the page saves what is pending.
 */
export function PromptSetting(props: {
  name: string;
  about: string;
  /** What to say under a prompt that is the operator's own. */
  customNote: string;
  stored: string;
  builtIn: string;
  disabled: boolean;
  setting: string;
  onSave: (value: string | null) => void;
}) {
  const shown = props.stored.trim() ? props.stored : props.builtIn;
  const [typed, setTyped] = useState(shown);
  const seeded = useRef(!props.disabled);
  useEffect(() => {
    if (props.disabled) {
      seeded.current = false;
      setTyped(shown);
    } else if (!seeded.current) {
      seeded.current = true;
      setTyped(shown);
    }
  }, [props.disabled, shown]);

  const latest = useRef(props);
  latest.current = props;
  const pending = useRef<{ timer: number; text: string } | null>(null);
  const flush = () => {
    const was = pending.current;
    if (!was) return;
    window.clearTimeout(was.timer);
    pending.current = null;
    const now = latest.current;
    if (now.disabled) return;
    const next = own(was.text, now.builtIn) ? was.text : "";
    if (next !== now.stored) now.onSave(next || null);
  };
  useEffect(() => flush, []);

  const change = (text: string) => {
    setTyped(text);
    if (pending.current) window.clearTimeout(pending.current.timer);
    pending.current = { text, timer: window.setTimeout(flush, PROMPT_REST_MS) };
  };
  const reset = () => {
    if (pending.current) window.clearTimeout(pending.current.timer);
    pending.current = null;
    setTyped(props.builtIn);
    if (props.stored) props.onSave(null);
  };
  const mark = useSearchMark([props.name, props.about]);
  const changed = own(typed, props.builtIn) && !props.disabled;
  return (
    <div className={styles.block} data-search={mark}>
      <div className={styles.name}>
        {props.name}
        {changed && <ChangedDot />}
      </div>
      <div className={styles.about}>{props.about}</div>
      <TextArea className={styles.prompt} rows={10} spellCheck={false} value={typed} disabled={props.disabled} data-setting={props.setting} onChange={(e) => change(e.target.value)} onBlur={flush} />
      {changed && (
        <div className={styles.foot}>
          <span className={styles.note}>{props.customNote}</span>
          <Button variant="quiet" data-action={`reset-${props.setting}`} onMouseDown={(e) => e.preventDefault()} onClick={reset}>
            <RotateCcw size={14} />
            {l10n.settingsPromptReset}
          </Button>
        </div>
      )}
    </div>
  );
}
