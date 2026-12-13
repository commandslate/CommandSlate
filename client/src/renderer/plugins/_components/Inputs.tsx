// The deck catalog's controls: Button, CheckBox, TextField, ChoicePicker and
// Slider, over the design system's own. An input writes through its bound
// value only, and one whose value is not bound is drawn inert; the panel watches the data model and saves what
// changed.
import { createComponentImplementation } from "@a2ui/react";
import { ButtonApi, CheckBoxApi, ChoicePickerApi, SliderApi, TextFieldApi } from "@a2ui/web_core/v1_0";
import { Circle, CircleDot } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";

import { Button } from "../../ui/Button.tsx";
import { Checkbox } from "../../ui/Checkbox.tsx";
import { cx } from "../../ui/cx.ts";
import { Field } from "../../ui/Field.tsx";
import { Slider } from "../../ui/Slider.tsx";
import { TextArea } from "../../ui/TextArea.tsx";
import { weightStyle } from "../_lib/weight.ts";
import styles from "./Inputs.module.scss";

const str = (value: unknown): string => (value === undefined || value === null ? "" : String(value));

/** Whether the component's `value` is bound to the data model, the one place an input can write; a literal one gets a setter that does nothing. */
const bound = (context: { componentModel: { properties: Record<string, unknown> } }): boolean => {
  const v = context.componentModel.properties.value;
  return v !== null && typeof v === "object" && !Array.isArray(v) && typeof (v as Record<string, unknown>)["@path"] === "string";
};

/** Disables every control inside it when [on] is false, and lays nothing out. */
function Inert(props: { on: boolean; children: ReactNode }) {
  return (
    <fieldset className={styles.inert} disabled={!props.on}>
      {props.children}
    </fieldset>
  );
}

/** Hands [ref] the element a `display: contents` wrapper holds, for a design-system control that takes no ref. */
const inner = (ref: ((element: Element | null) => void) | undefined) => (wrapper: HTMLSpanElement | null) => ref?.(wrapper?.firstElementChild ?? null);

type Checked = {
  validationErrors?: string[];
  validationResults?: Array<{ valid: boolean; message: string; severity: "error" | "warning" | "info" }>;
};

/** The first failing check's message in the danger colour, else its first warning or note. */
function Hint(props: { checked: Checked; errorsRef?: (element: Element | null) => void }) {
  const error = props.checked.validationErrors?.[0];
  const note = props.checked.validationResults?.find((r) => r.severity === "warning" || r.severity === "info")?.message;
  const text = error ?? note;
  if (!text) return null;
  return (
    <span ref={props.errorsRef} className={cx(styles.hint, error !== undefined && styles.error)}>
      {text}
    </span>
  );
}

function WithHint(props: { checked: Checked; errorsRef?: (element: Element | null) => void; weight: unknown; children: ReactNode }) {
  return (
    <div className={styles.control} style={weightStyle(props.weight)}>
      {props.children}
      <Hint checked={props.checked} errorsRef={props.errorsRef} />
    </div>
  );
}

export const PluginButton = createComponentImplementation(ButtonApi, ({ props, buildChild, accessibilityRef }) => {
  const enabled = props.isValid !== false && typeof props.action === "function";
  const variant = props.variant === "primary" ? "primary" : props.variant === "borderless" ? "quiet" : undefined;
  return (
    <span ref={inner(accessibilityRef)} className={styles.contents}>
      <Button
        className={styles.button}
        variant={variant}
        disabled={!enabled}
        title={props.isValid === false ? props.validationErrors?.[0] : undefined}
        style={weightStyle(props.weight)}
        // Inside the press itself: openUrl and copyText run only from a user activation.
        onClick={() => void props.action?.()}
      >
        {typeof props.child === "string" && buildChild(props.child)}
      </Button>
    </span>
  );
});

export const PluginCheckBox = createComponentImplementation(CheckBoxApi, ({ props, context, accessibilityRef, validationErrorsRef }) => (
  <WithHint checked={props} errorsRef={validationErrorsRef} weight={props.weight}>
    <Inert on={bound(context)}>
      <span ref={inner(accessibilityRef)} className={styles.contents}>
        <Checkbox checked={props.value === true} onChange={(checked) => props.setValue(checked)}>
          {str(props.label)}
        </Checkbox>
      </span>
    </Inert>
  </WithHint>
));

/** What a number field lets through as it is typed: a sign, digits and one point. */
const PARTIAL_NUMBER = /^-?\d*\.?\d*$/;

function TextInput(props: {
  label: string;
  placeholder: string;
  value: string;
  variant: string | undefined;
  invalid: boolean;
  /** Null for a field whose value is not bound: it shows its text and takes no typing. */
  write: ((text: string) => void) | null;
  accessibilityRef?: (element: Element | null) => void;
}) {
  // The field keeps what is typed, so a write round-tripping through the data model cannot move the caret.
  const [text, setText] = useState(props.value);
  useEffect(() => setText(props.value), [props.value]);
  const change = (next: string) => {
    if (!props.write || (props.variant === "number" && !PARTIAL_NUMBER.test(next))) return;
    setText(next);
    props.write(next);
  };
  const shared = {
    placeholder: props.placeholder || undefined,
    readOnly: props.write === null,
    "aria-invalid": props.invalid || undefined,
    "aria-label": props.label || undefined,
  };
  return (
    <label className={styles.field}>
      {props.label && <span className={styles.label}>{props.label}</span>}
      {props.variant === "longText" ? (
        <span ref={inner(props.accessibilityRef)} className={styles.contents}>
          <TextArea {...shared} rows={3} value={text} onChange={(e) => change(e.target.value)} />
        </span>
      ) : (
        <Field
          ref={props.accessibilityRef}
          {...shared}
          type={props.variant === "obscured" ? "password" : "text"}
          inputMode={props.variant === "number" ? "decimal" : undefined}
          value={text}
          onChange={(e) => change(e.target.value)}
        />
      )}
    </label>
  );
}

export const PluginTextField = createComponentImplementation(TextFieldApi, ({ props, context, accessibilityRef, validationErrorsRef }) => (
  <WithHint checked={props} errorsRef={validationErrorsRef} weight={props.weight}>
    <TextInput
      label={str(props.label)}
      placeholder={str(props.placeholder)}
      value={str(props.value)}
      variant={props.variant}
      invalid={(props.validationErrors?.length ?? 0) > 0}
      write={bound(context) ? (text) => props.setValue(text) : null}
      accessibilityRef={accessibilityRef}
    />
  </WithHint>
));

type Option = { label: string; value: string };

function Choices(props: {
  label: string;
  options: Option[];
  selected: string[];
  single: boolean;
  chips: boolean;
  write: (next: string[]) => void;
  accessibilityRef?: (element: Element | null) => void;
}) {
  const { selected, single } = props;
  const toggle = (v: string) => props.write(single ? [v] : selected.includes(v) ? selected.filter((s) => s !== v) : [...selected, v]);
  // `filterable` is ignored: a deck panel's lists are short.
  return (
    <div ref={props.accessibilityRef} className={styles.choices} role={single ? "radiogroup" : "group"} aria-label={props.label || undefined}>
      {props.label && <span className={styles.label}>{props.label}</span>}
      <div className={cx(styles.options, props.chips && styles.chips)}>
        {props.options.map((o) => {
          const on = selected.includes(o.value);
          if (props.chips)
            return (
              <Button key={o.value} variant={on ? "subtle" : "quiet"} aria-pressed={on} onClick={() => toggle(o.value)}>
                {o.label}
              </Button>
            );
          if (single)
            return (
              <button key={o.value} className={styles.radio} role="radio" aria-checked={on} onClick={() => toggle(o.value)}>
                {on ? <CircleDot size={14} aria-hidden /> : <Circle size={14} aria-hidden />}
                {o.label}
              </button>
            );
          return (
            <Checkbox key={o.value} checked={on} onChange={() => toggle(o.value)}>
              {o.label}
            </Checkbox>
          );
        })}
      </div>
    </div>
  );
}

export const PluginChoicePicker = createComponentImplementation(ChoicePickerApi, ({ props, context, accessibilityRef, validationErrorsRef }) => {
  const options: Option[] = (Array.isArray(props.options) ? props.options : [])
    .filter((o) => typeof o?.value === "string")
    .map((o) => ({ value: o.value, label: str(o.label) || o.value }));
  const value: unknown = props.value;
  const selected = Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : typeof value === "string" ? [value] : [];
  return (
    <WithHint checked={props} errorsRef={validationErrorsRef} weight={props.weight}>
      <Inert on={bound(context)}>
        <Choices
          label={str(props.label)}
          options={options}
          selected={selected}
          single={props.variant !== "multipleSelection"}
          chips={props.displayStyle === "chips"}
          write={(next) => props.setValue(next)}
          accessibilityRef={accessibilityRef}
        />
      </Inert>
    </WithHint>
  );
});

/** A value as the slider shows it: whole, or to two places. */
const shown = (v: number) => (Number.isInteger(v) ? String(v) : v.toFixed(2));

/** The most characters a slider from [min] to [max] by [step] shows, so its value's room never changes width. */
const widest = (min: number, max: number, step: number) => {
  const whole = Math.max(shown(min).length, shown(max).length);
  return Number.isInteger(min) && Number.isInteger(step) ? whole : Math.max(whole, (min < 0 ? 1 : 0) + String(Math.trunc(Math.max(Math.abs(min), Math.abs(max)))).length + 3);
};

export const PluginSlider = createComponentImplementation(SliderApi, ({ props, context, accessibilityRef, validationErrorsRef }) => {
  const min = Number.isFinite(props.min) ? Number(props.min) : 0;
  const max = Math.max(min + Number.EPSILON, Number.isFinite(props.max) ? Number(props.max) : 100);
  const raw = Number(props.value);
  const value = Number.isFinite(raw) ? Math.min(max, Math.max(min, raw)) : min;
  const steps = Number(props.steps);
  const step = Number.isInteger(steps) && steps >= 1 ? (max - min) / steps : (max - min) / 100;
  const label = str(props.label);
  return (
    <WithHint checked={props} errorsRef={validationErrorsRef} weight={props.weight}>
      <Inert on={bound(context)}>
        <div ref={accessibilityRef} className={styles.slider}>
          <Slider label={label} value={value} min={min} max={max} step={step} onChange={(v) => props.setValue(v)} />
          <span className={styles.value} style={{ minWidth: `${widest(min, max, step)}ch` }}>
            {shown(value)}
          </span>
        </div>
      </Inert>
    </WithHint>
  );
});
