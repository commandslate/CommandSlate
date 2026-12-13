import { useEffect, useState, type CSSProperties, type Ref } from "react";

import { l10n } from "../l10n.ts";
import { normalHex } from "../lib/hexColour.ts";
import { cx } from "./cx.ts";
import { Field } from "./Field.tsx";
import styles from "./ColorInput.module.scss";

const t = () => l10n.colorInput;

/**
 * An editable colour: a chip that opens the system's colour picker, and its
 * hex, which can be typed. [onChange] hears `#rrggbb` only, from the picker
 * or once the typed text is a whole hex colour.
 */
export function ColorInput(props: {
  value: string;
  onChange: (hex: string) => void;
  label?: string;
  disabled?: boolean;
  className?: string;
  style?: CSSProperties;
  ref?: Ref<HTMLDivElement>;
}) {
  const hex = normalHex(props.value);
  // The field keeps what is typed, so a half-typed hex is not snapped back by the value it has not changed yet.
  const [text, setText] = useState(hex ?? props.value);
  useEffect(() => setText(hex ?? props.value), [hex, props.value]);
  const label = props.label ?? "";
  const commit = (next: string) => {
    const whole = normalHex(next);
    if (whole && whole !== hex) props.onChange(whole);
  };
  // While typing only six digits are whole: `#e8a` is on its way to `#e8a06b`, not `#ee88aa`. Three are taken on leaving the field.
  const type = (next: string) => {
    setText(next);
    if (/^#?[0-9a-f]{6}$/i.test(next.trim())) commit(next);
  };
  return (
    <div ref={props.ref} className={cx(styles.input, props.className)} style={props.style}>
      {label && <span className={styles.label}>{label}</span>}
      <div className={styles.row}>
        <label className={cx(styles.chip, !hex && styles.invalid)} style={hex ? { background: hex } : undefined} title={t().pick(label)}>
          <input
            type="color"
            className={styles.native}
            value={hex ?? "#000000"}
            disabled={props.disabled}
            aria-label={t().pick(label)}
            onChange={(e) => {
              const picked = normalHex(e.target.value);
              if (picked) {
                setText(picked);
                commit(picked);
              }
            }}
          />
        </label>
        <Field
          className={styles.hex}
          value={text}
          disabled={props.disabled}
          spellCheck={false}
          maxLength={7}
          aria-label={t().hex(label)}
          aria-invalid={normalHex(text) === null || undefined}
          onChange={(e) => type(e.target.value)}
          onBlur={() => {
            const whole = normalHex(text);
            if (whole) {
              setText(whole);
              commit(whole);
            } else setText(hex ?? props.value);
          }}
        />
      </div>
    </div>
  );
}
