// What the Inputs group's controls share: whether a value is bound (the one
// place an input writes; an unbound one is drawn inert), a visible label,
// and the first failing check's message under the control, as the deck's
// own inputs draw them (Inputs.tsx, whose styles these reuse).
import { useA2uiSurface } from "@a2ui/react";
import { useCallback, useEffect, useRef, useState, type FocusEvent, type ReactNode } from "react";

import { cx } from "../../ui/cx.ts";
import { weightStyle } from "../_lib/weight.ts";
import styles from "./Inputs.module.scss";

export const str = (value: unknown): string => (value === undefined || value === null ? "" : String(value));

/** Whether the component's `value` is bound to the data model. */
export const bound = (context: { componentModel: { properties: Record<string, unknown> } }): boolean => {
  const v = context.componentModel.properties.value;
  return v !== null && typeof v === "object" && !Array.isArray(v) && typeof (v as Record<string, unknown>)["@path"] === "string";
};

/** Disables every control inside it when [on] is false, and lays nothing out. */
export function Inert(props: { on: boolean; children: ReactNode }) {
  return (
    <fieldset className={styles.inert} disabled={!props.on}>
      {props.children}
    </fieldset>
  );
}

type Checked = {
  validationErrors?: string[];
  validationResults?: Array<{ valid: boolean; message: string; severity: "error" | "warning" | "info" }>;
};

/** Whether a check is failing, for `aria-invalid`. */
export const failing = (checked: Checked): boolean => (checked.validationErrors?.length ?? 0) > 0;

/** A control's checks as shown: none until it is touched, and [touch] marks it touched. */
export type ShownChecks = Checked & { touch?: () => void };

/**
 * [checked] once the control is touched (the operator changed its [value] or
 * left it) or the surface was submitted (any action fired), else no checks at
 * all, so a required field is not red before anyone reached it. Pass the
 * result to both WithHint and `failing`, so the message and `aria-invalid`
 * keep in step; and the component's accessibilityRef through `target`, since
 * the renderer marks that element `aria-invalid` whenever a check fails.
 */
export function useShownChecks(checked: Checked, value: unknown): ShownChecks & { target: <T>(ref: T) => T | undefined } {
  const surface = useA2uiSurface();
  const [touched, setTouched] = useState(false);
  const key = JSON.stringify(value ?? null);
  const first = useRef(key);
  useEffect(() => {
    if (key !== first.current) setTouched(true);
  }, [key]);
  useEffect(() => {
    if (touched || !surface) return;
    const sub = surface.onAction.subscribe(() => setTouched(true));
    return () => sub.unsubscribe();
  }, [surface, touched]);
  const touch = useCallback(() => setTouched(true), []);
  // The inputs group's components take no `accessibility`, so the ref carries only the check state: held back until it shows.
  const target = useCallback(<T,>(ref: T): T | undefined => (touched ? ref : undefined), [touched]);
  return touched ? { ...checked, touch, target } : { touch, target };
}

/**
 * [shown] (a value read from props) as it is after this control's own writes,
 * for handlers that build the next value from the current one. Props catch up
 * only when the data model redraws the control, so keys sent faster than that
 * would each start from the same stale value: a step lost, a tag dropped, one
 * end of a range put back. `get` gives the last value written until props
 * reach it; a change from anywhere else is taken as it comes. Call `set` with
 * each value written.
 */
export function useLatest<T>(shown: T): { get: () => T; set: (next: T) => void } {
  const key = JSON.stringify(shown ?? null);
  const state = useRef({ value: shown, seen: key, pending: [] as string[] });
  const s = state.current;
  if (s.pending.length === 0) s.value = shown;
  else if (key !== s.seen) {
    if (s.pending.includes(key)) {
      // One of ours arriving: once the last has, props are current again.
      if (s.pending[s.pending.length - 1] === key) s.pending = [];
    } else {
      // Someone else's change: theirs wins.
      s.pending = [];
      s.value = shown;
    }
  }
  s.seen = key;
  return {
    get: () => state.current.value,
    set: (next) => {
      const s = state.current;
      const nextKey = JSON.stringify(next ?? null);
      s.value = next;
      // Writing what props already hold changes nothing to wait for.
      if (s.pending.length === 0 && nextKey === s.seen) return;
      s.pending.push(nextKey);
    },
  };
}

/** Whether focus leaving for [to] leaves the control: not to a part of it, nor to the menu it opened. */
const leaves = (e: FocusEvent<HTMLElement>): boolean => {
  const to = e.relatedTarget instanceof Element ? e.relatedTarget : null;
  return !to || (!e.currentTarget.contains(to) && !to.closest("[data-menu-layer]"));
};

/**
 * The control in a column with its first failing check's message (else
 * [problem], what the control itself finds wrong, else a warning or note)
 * under it, in its Row's or Column's share.
 */
export function WithHint(props: { checked: ShownChecks; problem?: string; errorsRef?: (element: Element | null) => void; weight: unknown; children: ReactNode }) {
  const error = props.checked.validationErrors?.[0] ?? props.problem;
  const note = props.checked.validationResults?.find((r) => r.severity === "warning" || r.severity === "info")?.message;
  const text = error ?? note;
  const touch = props.checked.touch;
  return (
    <div className={styles.control} style={weightStyle(props.weight)} onBlur={touch && ((e) => leaves(e) && touch())}>
      {props.children}
      {text && (
        <span ref={props.errorsRef} className={cx(styles.hint, error !== undefined && styles.error)}>
          {text}
        </span>
      )}
    </div>
  );
}

/** A control's visible label, tied to it by [id]. */
export function Label(props: { id: string; text: string; htmlFor?: string }) {
  if (!props.text) return null;
  return props.htmlFor ? (
    <label id={props.id} className={styles.label} htmlFor={props.htmlFor}>
      {props.text}
    </label>
  ) : (
    <span id={props.id} className={styles.label}>
      {props.text}
    </span>
  );
}
