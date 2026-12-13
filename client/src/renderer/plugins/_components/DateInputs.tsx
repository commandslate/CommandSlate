// The Inputs group's dates. DateTimeInput is A2UI v1.0's own (value, enableDate,
// enableTime, min, max, label) over the app's Field as a native date, time or
// date-and-time field, so the system's picker and its keyboard come with it.
// DateRange is two date fields writing `{start, end}` inside min and max
// (_lib/dates.ts): each picker stops at the other end, and an end typed past
// the other is kept as typed and called out, never swapped. Each writes ISO
// 8601 text through its bound value, and is drawn inert when the value is
// not bound.
//
// A field keeps what is being typed: a year typed digit by digit passes
// through 0002 and 0020, so only a complete value inside min and max is
// written as it is typed (nothing while half typed), and one outside them
// is held to them on leaving.
import { createComponentImplementation } from "@a2ui/react";
import { useEffect, useId, useState } from "react";

import { l10n } from "../../l10n.ts";
import { Field } from "../../ui/Field.tsx";
import { clampIso, dateBounds, dateMode, edgeBounds, pickRange, readIso, readRange, reversed, writeIso, type DateMode } from "../_lib/dates.ts";
import { DateRangeApi, DateTimeInputApi } from "../_lib/inputsApis.ts";
import styles from "./InputsGroup.module.scss";
import { bound, failing, Inert, Label, str, useLatest, useShownChecks, WithHint } from "./InputsGroupParts.tsx";

const INPUT_TYPE: Record<DateMode, string> = { date: "date", time: "time", datetime: "datetime-local" };

type Bounds = { min: string; max: string };

/** Whether a native field holding "" was emptied, not left half typed (which also reads as ""). */
const emptied = (input: HTMLInputElement) => input.value === "" && !input.validity.badInput;

/**
 * One native date, time or date-and-time field over [value] (as the field
 * shows it). [write] gets the value it should hold: a complete one inside
 * [bounds] as it is typed, "" when emptied (never while half typed), and on
 * leaving the field a complete one held to the bounds. [picker], else
 * [bounds], is what the system picker offers.
 */
function DateField(props: {
  mode: DateMode;
  value: string;
  bounds: Bounds;
  picker?: Bounds;
  write: (shown: string) => void;
  invalid: boolean;
  id?: string;
  label?: string;
  inputRef?: (element: Element | null) => void;
}) {
  const [text, setText] = useState(props.value);
  useEffect(() => setText(props.value), [props.value]);
  const { mode, bounds } = props;
  const picker = props.picker ?? bounds;
  return (
    <Field
      ref={props.inputRef}
      id={props.id}
      className={styles.date}
      type={INPUT_TYPE[mode]}
      min={picker.min || undefined}
      max={picker.max || undefined}
      value={text}
      aria-label={props.label}
      aria-invalid={props.invalid || undefined}
      onChange={(e) => {
        setText(e.target.value);
        const read = readIso(e.target.value, mode);
        if (read && clampIso(read, bounds) === read) props.write(read);
        else if (emptied(e.target) && props.value !== "") props.write("");
      }}
      onBlur={() => {
        const read = readIso(text, mode);
        // Half typed or empty: left as it is; the model keeps its last whole value (an emptied field already wrote "").
        if (!read) return;
        const held = clampIso(read, bounds);
        if (held !== props.value) props.write(held);
        setText(held);
      }}
    />
  );
}

export const PluginDateTimeInput = createComponentImplementation(DateTimeInputApi, ({ props, context, accessibilityRef, validationErrorsRef }) => {
  const id = useId();
  const mode = dateMode(props.enableDate, props.enableTime);
  const label = str(props.label);
  const checks = useShownChecks(props, props.value);
  return (
    <WithHint checked={checks} errorsRef={validationErrorsRef} weight={props.weight}>
      <Inert on={bound(context)}>
        <div className={styles.field}>
          <Label id={`${id}-label`} text={label} htmlFor={`${id}-input`} />
          <DateField
            id={`${id}-input`}
            inputRef={checks.target(accessibilityRef)}
            mode={mode}
            value={readIso(props.value, mode)}
            bounds={dateBounds(props.min, props.max, mode)}
            invalid={failing(checks)}
            write={(shown) => props.setValue(writeIso(shown, mode))}
          />
        </div>
      </Inert>
    </WithHint>
  );
});

export const PluginDateRange = createComponentImplementation(DateRangeApi, ({ props, context, accessibilityRef, validationErrorsRef }) => {
  const id = useId();
  const bounds = dateBounds(props.min, props.max, "date");
  const range = readRange(props.value);
  const label = str(props.label);
  const checks = useShownChecks(props, props.value);
  // One end written right after the other, before a redraw, must not put the first back.
  const latest = useLatest(range);
  // Each picker stops at the other end; one typed past it is kept, and said, never swapped.
  const pickers = edgeBounds(range, bounds);
  const insideOut = reversed(range);
  const edge = (which: "start" | "end", text: string) => (
    <label>
      <span className={styles.edgeLabel} aria-hidden>
        {text}
      </span>
      <DateField
        mode="date"
        value={range[which]}
        bounds={bounds}
        picker={pickers[which]}
        label={label ? `${label}: ${text}` : text}
        invalid={failing(checks) || insideOut}
        write={(shown) => {
          const next = pickRange(latest.get(), which, shown, bounds);
          latest.set(next);
          props.setValue(next);
        }}
      />
    </label>
  );
  const startLabel = str(props.startLabel) || l10n.pluginInputs.start;
  const endLabel = str(props.endLabel) || l10n.pluginInputs.end;
  return (
    <WithHint checked={checks} problem={insideOut ? l10n.pluginInputs.reversed(startLabel, endLabel) : undefined} errorsRef={validationErrorsRef} weight={props.weight}>
      <Inert on={bound(context)}>
        <div
          ref={checks.target(accessibilityRef)}
          className={styles.field}
          role="group"
          aria-labelledby={label ? `${id}-label` : undefined}
          aria-label={label ? undefined : `${l10n.pluginInputs.start} – ${l10n.pluginInputs.end}`}
        >
          <Label id={`${id}-label`} text={label} />
          <div className={styles.range}>
            {edge("start", startLabel)}
            {edge("end", endLabel)}
          </div>
        </div>
      </Inert>
    </WithHint>
  );
});
