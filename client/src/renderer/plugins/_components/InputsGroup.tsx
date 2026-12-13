// The Inputs group's choice and number controls: Switch, Select,
// SegmentedControl, RadioGroup, NumberStepper, TagInput and RangeSlider,
// over the app's own Switch, Select, Menu, Field, IconButton and Slider look.
// Each writes through its bound value only (the plugin hears a `data`
// event), and one whose value is not bound is drawn inert. Every control
// works from the keyboard; the RangeSlider's handles are two native range
// inputs, so arrows, Page Up/Down, Home and End move them.
import { createComponentImplementation } from "@a2ui/react";
import { Check, ChevronDown, Minus, Plus, X } from "lucide-react";
import { useEffect, useId, useRef, useState, type CSSProperties, type KeyboardEvent } from "react";

import { l10n } from "../../l10n.ts";
import { cx } from "../../ui/cx.ts";
import { Field } from "../../ui/Field.tsx";
import { IconButton } from "../../ui/IconButton.tsx";
import { Menu } from "../../ui/Menu.tsx";
import { Select } from "../../ui/Select.tsx";
import { Switch } from "../../ui/Switch.tsx";
import { NumberStepperApi, RadioGroupApi, RangeSliderApi, SegmentedControlApi, SelectApi, SwitchApi, TagInputApi } from "../_lib/inputsApis.ts";
import {
  addTag,
  filterOptions,
  moveHandle,
  numberLimits,
  rangeLimits,
  readNumber,
  readOptions,
  readPicked,
  readRange,
  readTags,
  snapNumber,
  stepNumber,
  tagSuggestions,
  togglePicked,
  MAX_TAGS,
  type Option,
} from "../_lib/inputValues.ts";
import styles from "./InputsGroup.module.scss";
import { bound, failing, Inert, Label, str, useLatest, useShownChecks, WithHint } from "./InputsGroupParts.tsx";

const words = l10n.pluginInputs;

/** Moves the keyboard to the next, previous, first or last of [items] from the one holding it; true when the key was one of those. */
function roveFocus(e: KeyboardEvent, items: HTMLElement[], vertical = true): boolean {
  const at = items.indexOf(document.activeElement as HTMLElement);
  const next = vertical ? "ArrowDown" : "ArrowRight";
  const prev = vertical ? "ArrowUp" : "ArrowLeft";
  let to: number | null = null;
  if (e.key === next || (!vertical && e.key === "ArrowDown")) to = at < 0 ? 0 : (at + 1) % items.length;
  else if (e.key === prev || (!vertical && e.key === "ArrowUp")) to = at <= 0 ? items.length - 1 : at - 1;
  else if (e.key === "Home") to = 0;
  else if (e.key === "End") to = items.length - 1;
  if (to === null || items.length === 0) return false;
  e.preventDefault();
  items[to].focus();
  return true;
}

export const PluginSwitch = createComponentImplementation(SwitchApi, ({ props, context, accessibilityRef }) => {
  const label = str(props.label);
  return (
    <WithHint checked={{}} weight={props.weight}>
      <Inert on={bound(context)}>
        {/* A click on the words presses the switch, as a label's does. */}
        <label ref={accessibilityRef} className={styles.switchRow}>
          <Switch on={props.value === true} label={label} onChange={(on) => props.setValue(on)} />
          <span aria-hidden>{label}</span>
        </label>
      </Inert>
    </WithHint>
  );
});

/** The open list of a searchable or multiple Select: a filter box, then the options as a listbox. */
function OptionList(props: { label: string; width?: number; options: Option[]; picked: string[]; multiple: boolean; searchable: boolean; pick: (value: string) => void }) {
  const [query, setQuery] = useState("");
  const list = useRef<HTMLDivElement>(null);
  const shown = filterOptions(props.options, query);
  const options = () => Array.from(list.current?.querySelectorAll<HTMLElement>("[role=option]") ?? []);
  const search = useRef<HTMLInputElement>(null);
  useEffect(() => {
    // The filter box takes the keyboard; without one, the picked option (else the first). On the next
    // frame: the menu is hidden until it is placed, and a hidden element cannot take focus.
    const frame = requestAnimationFrame(() => {
      if (props.searchable) search.current?.focus();
      else (options().find((o) => o.getAttribute("aria-selected") === "true") ?? options()[0])?.focus();
    });
    return () => cancelAnimationFrame(frame);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, as it opens
  }, []);
  return (
    // As wide as its trigger at least, so the list lines up under it.
    <div className={styles.panel} style={props.width ? { minWidth: props.width } : undefined}>
      {props.searchable && (
        <Field
          ref={search}
          autoFocus
          type="search"
          placeholder={words.search}
          aria-label={props.label ? `${words.search}: ${props.label}` : words.search}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown") {
              e.preventDefault();
              options()[0]?.focus();
            } else if (e.key === "Enter" && shown.length > 0) {
              e.preventDefault();
              props.pick(shown[0].value);
            }
          }}
        />
      )}
      <div ref={list} className={styles.list} role="listbox" aria-label={props.label || undefined} aria-multiselectable={props.multiple || undefined} onKeyDown={(e) => roveFocus(e, options())}>
        {shown.map((o) => {
          const on = props.picked.includes(o.value);
          return (
            <button key={o.value} className={styles.option} role="option" aria-selected={on} tabIndex={-1} onClick={() => props.pick(o.value)}>
              <span className={styles.tick}>{on && <Check size={14} aria-hidden />}</span>
              {o.label}
            </button>
          );
        })}
        {shown.length === 0 && <span className={styles.empty}>{words.noMatches}</span>}
      </div>
    </div>
  );
}

export const PluginSelect = createComponentImplementation(SelectApi, ({ props, context, accessibilityRef, validationErrorsRef }) => {
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const options = readOptions(props.options);
  const multiple = props.multiple === true;
  const picked = readPicked(props.value).filter((v) => multiple || options.some((o) => o.value === v));
  const label = str(props.label);
  const placeholder = str(props.placeholder) || words.choose;
  const live = bound(context);
  const checks = useShownChecks(props, props.value);
  // Several options toggled faster than a redraw each toggle the list as last written.
  const latest = useLatest(picked);
  // A short single choice is the app's own Select, a native menu where the window has them.
  if (!multiple && props.searchable !== true && picked.length === 1) {
    return (
      <WithHint checked={checks} errorsRef={validationErrorsRef} weight={props.weight}>
        <div ref={checks.target(accessibilityRef)} className={styles.field}>
          <Label id={`${id}-label`} text={label} />
          <Select value={picked[0]} options={options} label={label || placeholder} disabled={!live} onChange={(v) => props.setValue(v)} />
        </div>
      </WithHint>
    );
  }
  const names = picked.map((v) => options.find((o) => o.value === v)?.label ?? v);
  const summary = names.length === 0 ? null : names.length <= 2 ? names.join(", ") : words.picked(names.length);
  return (
    <WithHint checked={checks} errorsRef={validationErrorsRef} weight={props.weight}>
      <div ref={checks.target(accessibilityRef)} className={styles.field}>
        <Label id={`${id}-label`} text={label} />
        <Menu
          bare
          trigger={(open, toggle) => (
            <button
              ref={trigger}
              className={styles.trigger}
              aria-haspopup="listbox"
              aria-expanded={open}
              aria-label={label ? `${label}: ${summary ?? placeholder}` : (summary ?? placeholder)}
              aria-invalid={failing(checks) || undefined}
              disabled={!live}
              onClick={toggle}
            >
              <span className={cx(styles.triggerText, summary === null && styles.placeholder)}>{summary ?? placeholder}</span>
              <ChevronDown size={14} aria-hidden />
            </button>
          )}
        >
          {(close) => (
            <OptionList
              label={label}
              width={trigger.current?.offsetWidth}
              options={options}
              picked={picked}
              multiple={multiple}
              searchable={props.searchable === true}
              pick={(v) => {
                if (multiple) {
                  const next = togglePicked(latest.get(), v, options);
                  latest.set(next);
                  return props.setValue(next);
                }
                props.setValue(v);
                close();
                trigger.current?.focus();
              }}
            />
          )}
        </Menu>
      </div>
    </WithHint>
  );
});

/**
 * One of [options] as radios: a radiogroup whose arrows move the choice, as
 * a native radio group's do, and only the picked one (else the first) in
 * the tab order.
 */
function RadioChoices(props: {
  look: "segments" | "radios";
  horizontal: boolean;
  label: string;
  labelId: string;
  options: Option[];
  picked: string;
  invalid: boolean;
  write: (value: string) => void;
  groupRef?: (element: Element | null) => void;
}) {
  const group = useRef<HTMLDivElement | null>(null);
  const focusable = props.options.some((o) => o.value === props.picked) ? props.picked : props.options[0]?.value;
  const onKeyDown = (e: KeyboardEvent) => {
    const radios = Array.from(group.current?.querySelectorAll<HTMLElement>("[role=radio]") ?? []);
    if (roveFocus(e, radios, props.look === "radios" && !props.horizontal)) {
      const to = radios.indexOf(document.activeElement as HTMLElement);
      if (to >= 0) props.write(props.options[to].value);
    }
  };
  return (
    <div
      ref={(el) => {
        group.current = el;
        props.groupRef?.(el);
      }}
      className={props.look === "segments" ? styles.segments : cx(styles.radios, props.horizontal && styles.horizontal)}
      role="radiogroup"
      aria-labelledby={props.label ? props.labelId : undefined}
      aria-invalid={props.invalid || undefined}
      onKeyDown={onKeyDown}
    >
      {props.options.map((o) => {
        const on = o.value === props.picked;
        return (
          <button
            key={o.value}
            className={props.look === "segments" ? styles.segment : styles.radio}
            role="radio"
            aria-checked={on}
            tabIndex={o.value === focusable ? 0 : -1}
            title={props.look === "segments" ? o.label : undefined}
            onClick={() => props.write(o.value)}
          >
            {props.look === "radios" && <span className={styles.dot} aria-hidden />}
            {o.label}
          </button>
        );
      })}
    </div>
  );
}

export const PluginSegmentedControl = createComponentImplementation(SegmentedControlApi, ({ props, context, accessibilityRef }) => {
  const id = useId();
  const label = str(props.label);
  return (
    <WithHint checked={{}} weight={props.weight}>
      <Inert on={bound(context)}>
        <div className={styles.field}>
          <Label id={`${id}-label`} text={label} />
          <RadioChoices
            look="segments"
            horizontal
            label={label}
            labelId={`${id}-label`}
            options={readOptions(props.options)}
            picked={str(props.value)}
            invalid={false}
            write={(v) => props.setValue(v)}
            groupRef={accessibilityRef}
          />
        </div>
      </Inert>
    </WithHint>
  );
});

export const PluginRadioGroup = createComponentImplementation(RadioGroupApi, ({ props, context, accessibilityRef, validationErrorsRef }) => {
  const id = useId();
  const label = str(props.label);
  const checks = useShownChecks(props, props.value);
  return (
    <WithHint checked={checks} errorsRef={validationErrorsRef} weight={props.weight}>
      <Inert on={bound(context)}>
        <div className={styles.field}>
          <Label id={`${id}-label`} text={label} />
          <RadioChoices
            look="radios"
            horizontal={props.direction === "horizontal"}
            label={label}
            labelId={`${id}-label`}
            options={readOptions(props.options)}
            picked={str(props.value)}
            invalid={failing(checks)}
            write={(v) => props.setValue(v)}
            groupRef={checks.target(accessibilityRef)}
          />
        </div>
      </Inert>
    </WithHint>
  );
});

/** A number shown as it is written, whole or to the places its step has. */
const numberText = (n: number | null) => (n === null ? "" : String(n));

export const PluginNumberStepper = createComponentImplementation(NumberStepperApi, ({ props, context, accessibilityRef, validationErrorsRef }) => {
  const id = useId();
  const limits = numberLimits(props.min, props.max, props.step);
  const value = readNumber(props.value);
  const label = str(props.label);
  // The box keeps what is typed; it is read, snapped and written on Enter or leaving it.
  const [text, setText] = useState(numberText(value));
  useEffect(() => setText(numberText(value)), [value]);
  // Keys faster than a redraw each step from the last value written, not the one drawn.
  const latest = useLatest(value);
  const write = (n: number) => {
    setText(numberText(n));
    if (n === latest.get()) return;
    latest.set(n);
    props.setValue(n);
  };
  const commit = () => {
    const typed = readNumber(text);
    if (typed === null) return setText(numberText(latest.get()));
    write(snapNumber(typed, limits));
  };
  const step = (direction: 1 | -1, times = 1) => {
    let n = latest.get();
    for (let i = 0; i < times; i++) n = stepNumber(n, direction, limits);
    if (n !== null) write(n);
  };
  const atMin = value !== null && limits.min !== null && value <= limits.min;
  const atMax = value !== null && limits.max !== null && value >= limits.max;
  const checks = useShownChecks(props, props.value);
  return (
    <WithHint checked={checks} errorsRef={validationErrorsRef} weight={props.weight}>
      <Inert on={bound(context)}>
        <div className={styles.field}>
          <Label id={`${id}-label`} text={label} htmlFor={`${id}-input`} />
          <div className={styles.stepper}>
            <IconButton aria-label={words.decrease(label)} title={words.decrease(label)} tabIndex={-1} disabled={atMin} onClick={() => step(-1)}>
              <Minus size={14} aria-hidden />
            </IconButton>
            <Field
              ref={checks.target(accessibilityRef)}
              id={`${id}-input`}
              className={styles.number}
              role="spinbutton"
              inputMode="decimal"
              aria-valuenow={value ?? undefined}
              aria-valuemin={limits.min ?? undefined}
              aria-valuemax={limits.max ?? undefined}
              aria-invalid={failing(checks) || undefined}
              value={text}
              onChange={(e) => /^-?\d*\.?\d*$/.test(e.target.value) && setText(e.target.value)}
              onBlur={commit}
              onKeyDown={(e) => {
                if (e.key === "ArrowUp" || e.key === "ArrowDown") {
                  e.preventDefault();
                  step(e.key === "ArrowUp" ? 1 : -1);
                } else if (e.key === "PageUp" || e.key === "PageDown") {
                  // Ten steps at a time, as a spinbutton's Page keys go.
                  e.preventDefault();
                  step(e.key === "PageUp" ? 1 : -1, 10);
                } else if (e.key === "Home" && limits.min !== null) {
                  e.preventDefault();
                  write(limits.min);
                } else if (e.key === "End" && limits.max !== null) {
                  e.preventDefault();
                  write(limits.max);
                } else if (e.key === "Enter") commit();
              }}
            />
            <IconButton aria-label={words.increase(label)} title={words.increase(label)} tabIndex={-1} disabled={atMax} onClick={() => step(1)}>
              <Plus size={14} aria-hidden />
            </IconButton>
          </div>
        </div>
      </Inert>
    </WithHint>
  );
});

/** The most suggestions shown under a TagInput at once. */
const SHOWN_SUGGESTIONS = 8;

export const PluginTagInput = createComponentImplementation(TagInputApi, ({ props, context, accessibilityRef, validationErrorsRef }) => {
  const id = useId();
  const tags = readTags(props.value);
  const suggestions = readTags(props.suggestions);
  const label = str(props.label);
  const rules = { suggestions, allowCustom: props.allowCustom !== false, max: props.maxTags ?? MAX_TAGS };
  const [text, setText] = useState("");
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const offered = open ? tagSuggestions(suggestions, tags, text).slice(0, SHOWN_SUGGESTIONS) : [];
  const live = bound(context);
  const checks = useShownChecks(props, props.value);
  // Enter, comma and Backspace faster than a redraw each work on the tags as last written.
  const latest = useLatest(tags);
  const write = (next: string[]) => {
    latest.set(next);
    props.setValue(next);
  };
  const add = (tag: string) => {
    const next = addTag(latest.get(), tag, rules);
    if (!next) return;
    write(next);
    setText("");
    setActive(-1);
  };
  const remove = (tag: string) => write(latest.get().filter((t) => t !== tag));
  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      if (offered.length === 0) return;
      e.preventDefault();
      setOpen(true);
      setActive((a) => (e.key === "ArrowDown" ? (a + 1) % offered.length : a <= 0 ? offered.length - 1 : a - 1));
    } else if (e.key === "Enter" || e.key === ",") {
      const pick = active >= 0 ? offered[active] : text;
      if (!pick.trim()) return;
      e.preventDefault();
      add(pick);
    } else if (e.key === "Escape" && open) {
      e.stopPropagation();
      setOpen(false);
    } else if (e.key === "Backspace" && e.currentTarget.value === "" && latest.get().length > 0) {
      const now = latest.get();
      remove(now[now.length - 1]);
    }
  };
  return (
    <WithHint checked={checks} errorsRef={validationErrorsRef} weight={props.weight}>
      <Inert on={live}>
        {/* The suggestions float under the box, over what follows, as a menu does. */}
        <div className={cx(styles.field, styles.tagBox)}>
          <Label id={`${id}-label`} text={label} htmlFor={`${id}-input`} />
          <div className={styles.tags}>
            {tags.map((tag) => (
              <span key={tag} className={styles.tag}>
                <span className={styles.tagText}>{tag}</span>
                <button className={styles.untag} aria-label={words.removeTag(tag)} title={words.removeTag(tag)} onClick={() => remove(tag)}>
                  <X size={12} aria-hidden />
                </button>
              </span>
            ))}
            <input
              ref={checks.target(accessibilityRef)}
              id={`${id}-input`}
              className={styles.tagField}
              role="combobox"
              aria-autocomplete="list"
              aria-expanded={offered.length > 0}
              aria-controls={`${id}-list`}
              aria-activedescendant={active >= 0 && offered[active] ? `${id}-s${active}` : undefined}
              aria-label={label ? undefined : words.addTag}
              aria-invalid={failing(checks) || undefined}
              placeholder={tags.length === 0 ? str(props.placeholder) || words.addTag : undefined}
              disabled={!live || tags.length >= rules.max}
              value={text}
              onChange={(e) => {
                setText(e.target.value.replace(",", ""));
                setOpen(true);
                setActive(-1);
              }}
              onFocus={() => setOpen(true)}
              onBlur={() => setOpen(false)}
              onKeyDown={onKeyDown}
            />
          </div>
          <div id={`${id}-list`} role="listbox" aria-label={label || words.addTag} className={offered.length > 0 ? styles.suggestions : undefined} hidden={offered.length === 0}>
            {offered.map((s, i) => (
              <div
                key={s}
                id={`${id}-s${i}`}
                className={styles.option}
                role="option"
                aria-selected={i === active}
                data-active={i === active}
                // Down, not click, so the box keeps the keyboard.
                onMouseDown={(e) => {
                  e.preventDefault();
                  add(s);
                }}
              >
                {s}
              </div>
            ))}
          </div>
        </div>
      </Inert>
    </WithHint>
  );
});

export const PluginRangeSlider = createComponentImplementation(RangeSliderApi, ({ props, context, accessibilityRef }) => {
  const id = useId();
  const limits = rangeLimits(props.min, props.max, props.step);
  const range = readRange(props.value, limits);
  const label = str(props.label);
  const at = (n: number) => `${((n - limits.min) / (limits.max - limits.min)) * 100}%`;
  // Keys faster than a redraw move each handle against the other as last written, so they never cross.
  const latest = useLatest(range);
  const move = (handle: 0 | 1, to: number, input: HTMLInputElement) => {
    const now = latest.get();
    const next = moveHandle(now, handle, to, limits);
    // The browser has already moved the thumb; one held at the other handle goes back at once.
    input.value = String(next[handle]);
    if (next[0] === now[0] && next[1] === now[1]) return;
    latest.set(next);
    props.setValue(next);
  };
  const thumb = (handle: 0 | 1) => (
    <input
      className={styles.thumb}
      // Two thumbs at one end: the one that can still move lies on top.
      style={handle === 0 && range[0] > (limits.min + limits.max) / 2 ? { zIndex: 1 } : undefined}
      type="range"
      min={limits.min}
      max={limits.max}
      step={limits.step}
      value={range[handle]}
      aria-label={handle === 0 ? words.low(label) : words.high(label)}
      onChange={(e) => move(handle, Number(e.target.value), e.currentTarget)}
    />
  );
  return (
    <WithHint checked={{}} weight={props.weight}>
      <Inert on={bound(context)}>
        <div ref={accessibilityRef} className={styles.field} role="group" aria-labelledby={label ? `${id}-label` : undefined}>
          <div className={styles.rangeHead}>
            <Label id={`${id}-label`} text={label} />
            <span className={styles.rangeValue} aria-hidden>
              {range[0]} – {range[1]}
            </span>
          </div>
          <div className={styles.twoThumbs} style={{ "--low": at(range[0]), "--high": at(range[1]) } as CSSProperties}>
            {thumb(0)}
            {thumb(1)}
          </div>
        </div>
      </Inert>
    </WithHint>
  );
});
