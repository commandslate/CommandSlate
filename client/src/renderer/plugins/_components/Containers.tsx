// The deck catalog's interactive containers, over the app's own controls:
// Accordion (sections that fold open), Menu (a button opening a menu of
// actions, ui/Menu), Popover (a button opening a panel of other components,
// a bare ui/Menu), Tooltip (ui/Tooltip's bubble on its child, on hover or focus),
// Stepper (steps with Back and Next, the step written to the data model),
// Splitter (two panes and a ui/Splitter seam) and Hotkey (a chord that fires
// an action, never one of the app's own). Every one answers the keyboard.
import { createComponentImplementation } from "@a2ui/react";
import { Check, ChevronRight } from "lucide-react";
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode, type RefObject } from "react";

import { l10n } from "../../l10n.ts";
import { chordLabel, chordOf, defaultChord, KEY_ACTIONS, pluginKeyId, pluginOverridesOf, useBindings } from "../../lib/keybindings.ts";
import { useObject } from "../../lib/settings.ts";
import { getState, useStore } from "../../store.ts";
import { Button } from "../../ui/Button.tsx";
import { cx } from "../../ui/cx.ts";
import { Menu, MenuItem } from "../../ui/Menu.tsx";
import { SplitSeam } from "../../ui/Splitter.tsx";
import { AnchoredTooltip, OPEN_AFTER } from "../../ui/Tooltip.tsx";
import { AccordionApi, HotkeyApi, MenuApi, PopoverApi, SplitterApi, StepperApi, TooltipApi } from "../_lib/containerApis.ts";
import { clampShare, clampStep, hotkeyRefusal, parseHotkey, sameChord, shareAfterDrag, shareBounds, systemChords } from "../_lib/containers.ts";
import { usePage } from "../_lib/pageContext.ts";
import { usePlugins } from "../_lib/plugins.ts";
import { weightStyle } from "../_lib/weight.ts";
import styles from "./Containers.module.scss";

const str = (value: unknown): string => (value === undefined || value === null ? "" : String(value));
const childId = (value: unknown): string | null => (typeof value === "string" && value !== "" ? value : null);

/** Whether the component's [key] is bound to the data model, the one place it can write. */
const isBound = (context: { componentModel: { properties: Record<string, unknown> } }, key: string): boolean => {
  const v = context.componentModel.properties[key];
  return v !== null && typeof v === "object" && !Array.isArray(v) && typeof (v as Record<string, unknown>)["@path"] === "string";
};

const VARIANT: Record<string, "primary" | "quiet" | undefined> = { primary: "primary", borderless: "quiet" };

/** Moves focus among [selector]'s matches inside [root] for the arrow keys, Home and End; true when it moved. */
function roveFocus(event: ReactKeyboardEvent | KeyboardEvent, root: Element | null, selector: string, keys: { next: string; previous: string }): boolean {
  if (!root) return false;
  const all = [...root.querySelectorAll<HTMLElement>(selector)].filter((el) => !(el as HTMLButtonElement).disabled);
  if (all.length === 0) return false;
  const at = all.indexOf(document.activeElement as HTMLElement);
  const to = event.key === keys.next ? (at + 1) % all.length : event.key === keys.previous ? (at - 1 + all.length) % all.length : event.key === "Home" ? 0 : event.key === "End" ? all.length - 1 : -1;
  if (to < 0) return false;
  event.preventDefault();
  all[to]!.focus();
  return true;
}

// ---- Accordion

type Section = { title: string; child: string | null; open: boolean };

function Accordion(props: { items: Section[]; multiple: boolean; buildChild: (id: string) => ReactNode; weight: unknown; accessibilityRef?: (element: Element | null) => void }) {
  const base = useId();
  const [open, setOpen] = useState<ReadonlySet<number>>(() => {
    const first = props.items.flatMap((s, i) => (s.open ? [i] : []));
    return new Set(props.multiple ? first : first.slice(0, 1));
  });
  const root = useRef<HTMLDivElement | null>(null);
  const toggle = (i: number) =>
    setOpen((was) => {
      const now = new Set(props.multiple ? was : [...was].filter((n) => n === i));
      if (now.has(i)) now.delete(i);
      else now.add(i);
      return now;
    });
  return (
    <div
      ref={(el) => {
        root.current = el;
        props.accessibilityRef?.(el);
      }}
      className={styles.accordion}
      style={weightStyle(props.weight)}
      onKeyDown={(e) => {
        if ((e.target as Element).matches?.("[data-accordion-header]")) roveFocus(e, root.current, ":scope > section > h3 > [data-accordion-header]", { next: "ArrowDown", previous: "ArrowUp" });
      }}
    >
      {props.items.map((section, i) => {
        const expanded = open.has(i);
        return (
          <section key={i} className={styles.section}>
            <h3 className={styles.heading}>
              <button type="button" id={`${base}-h${i}`} className={styles.header} aria-expanded={expanded} aria-controls={`${base}-p${i}`} data-accordion-header="" onClick={() => toggle(i)}>
                <ChevronRight size={14} className={cx(styles.chevron, expanded && styles.turned)} aria-hidden />
                <span className={styles.title}>{section.title}</span>
              </button>
            </h3>
            <div id={`${base}-p${i}`} role="region" aria-labelledby={`${base}-h${i}`} hidden={!expanded} className={styles.panel}>
              {expanded && section.child && props.buildChild(section.child)}
            </div>
          </section>
        );
      })}
    </div>
  );
}

export const PluginAccordion = createComponentImplementation(AccordionApi, ({ props, buildChild, accessibilityRef }) => {
  const items: Section[] = (Array.isArray(props.items) ? props.items : []).map((s) => ({ title: str(s?.title), child: childId(s?.child), open: s?.open === true }));
  if (items.length === 0) return null;
  return <Accordion items={items} multiple={props.multiple === true} buildChild={buildChild} weight={props.weight} accessibilityRef={accessibilityRef} />;
});

// ---- Menu and Popover

/** A menu's keys that walk its rows, kept while it opens so none is lost. */
const MENU_KEYS = new Set(["ArrowDown", "ArrowUp", "Home", "End"]);
/** Letters typed within this long of each other make one type-ahead search. */
const TYPE_AHEAD_MS = 500;
/** Whether an opening menu keeps [event]'s key for when its rows are drawn: the arrows, Home, End and a typed letter. */
const menuWaits = (event: Pick<KeyboardEvent, "key" | "altKey" | "ctrlKey" | "metaKey">) =>
  MENU_KEYS.has(event.key) || (!event.altKey && !event.ctrlKey && !event.metaKey && event.key.length === 1 && event.key !== " ");

/**
 * While [open], puts focus on the first of [selector] in the menu layer just
 * opened. In a `menu` the arrow keys, Home and End walk the rows and typing
 * jumps to the row it starts; in a `dialog` Tab and Shift+Tab stay inside.
 * When it shuts, focus goes back to the trigger in [anchor]. A native menu
 * (macOS) has no layer and answers the keys itself.
 *
 * Every step reads where focus is now, never a value from the last render, so
 * keys faster than a redraw each count. Keys pressed between the press that
 * opens a menu and its first row taking focus are kept and played after: the
 * returned handlers go on the anchor.
 */
function useLayerFocus(open: boolean, anchor: RefObject<HTMLElement | null>, selector: string, mode: "menu" | "dialog") {
  const waits = (event: Pick<KeyboardEvent, "key" | "altKey" | "ctrlKey" | "metaKey">) => mode === "menu" && menuWaits(event);
  const queued = useRef<string[]>([]);
  const opening = useRef(false);
  useEffect(() => {
    if (!open) {
      queued.current = [];
      opening.current = false;
      return;
    }
    const button = anchor.current?.querySelector<HTMLElement>("button[aria-haspopup]");
    let layer: Element | null = null;
    let typed = "";
    let typedAt = 0;
    const typeAhead = (key: string): boolean => {
      if (!layer || key.length !== 1 || key === " ") return false;
      const now = performance.now();
      typed = now - typedAt < TYPE_AHEAD_MS ? typed + key.toLowerCase() : key.toLowerCase();
      typedAt = now;
      const rows = [...layer.querySelectorAll<HTMLElement>(selector)];
      const at = rows.indexOf(document.activeElement as HTMLElement);
      // One letter moves on past the row in focus; more go on matching from it.
      const from = typed.length === 1 ? at + 1 : Math.max(at, 0);
      const hit = [...rows.slice(from), ...rows.slice(0, from)].find((row) => row.textContent?.trim().toLowerCase().startsWith(typed));
      hit?.focus();
      return hit !== undefined;
    };
    const trap = (back: boolean): boolean => {
      const stops = layer ? [...layer.querySelectorAll<HTMLElement>(selector)] : [];
      if (stops.length === 0) return false;
      const at = stops.indexOf(document.activeElement as HTMLElement);
      stops[(at + (back ? -1 : 1) + stops.length) % stops.length]!.focus();
      return true;
    };
    /** [event]'s key in the open layer; true when it was answered. */
    const answer = (event: Pick<KeyboardEvent, "key" | "shiftKey" | "altKey" | "ctrlKey" | "metaKey" | "preventDefault">): boolean => {
      if (!layer) return false;
      if (mode === "dialog") {
        if (event.key !== "Tab") return false;
        event.preventDefault();
        return trap(event.shiftKey);
      }
      if (MENU_KEYS.has(event.key)) {
        // Moving by a key starts the typing afresh.
        typed = "";
        return roveFocus(event as KeyboardEvent, layer, selector, { next: "ArrowDown", previous: "ArrowUp" });
      }
      if (event.altKey || event.ctrlKey || event.metaKey || !typeAhead(event.key)) return false;
      event.preventDefault();
      return true;
    };
    const frame = requestAnimationFrame(() => {
      const layers = document.querySelectorAll("[data-menu-layer]");
      layer = layers[layers.length - 1] ?? null;
      layer?.querySelector<HTMLElement>(selector)?.focus();
      opening.current = false;
      for (const key of queued.current.splice(0)) answer({ key, shiftKey: false, altKey: false, ctrlKey: false, metaKey: false, preventDefault: () => {} });
    });
    const onKey = (event: KeyboardEvent) => {
      if (layer?.contains(document.activeElement)) answer(event);
      // Open but its rows not yet in focus: wherever focus went meanwhile, the key waits with the rest.
      else if (!layer && mode === "menu" && !event.defaultPrevented && menuWaits(event)) {
        queued.current.push(event.key);
        event.preventDefault();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("keydown", onKey);
      // Back to the trigger, unless the operator has gone on somewhere else.
      if (button && (document.activeElement === document.body || layer?.contains(document.activeElement))) button.focus();
    };
  }, [open, anchor, selector, mode]);
  return {
    // The press that opens it: from here until the first row has focus, its keys wait.
    onClickCapture: () => {
      if (!open) opening.current = true;
    },
    onKeyDownCapture: (event: ReactKeyboardEvent) => {
      if (!opening.current || mode !== "menu" || !waits(event)) return;
      queued.current.push(event.key);
      event.preventDefault();
    },
  };
}

/** ui/Menu's trigger, as a Button of the asked-for variant, telling the hook when it opens. */
function Trigger(props: { open: boolean; toggle: () => void; label: string; variant: string | undefined; popup: "menu" | "dialog"; onOpen: (open: boolean) => void }) {
  const { open, onOpen } = props;
  useEffect(() => onOpen(open), [open, onOpen]);
  return (
    <Button type="button" className={styles.trigger} variant={VARIANT[props.variant ?? ""]} aria-haspopup={props.popup} aria-expanded={props.open} onClick={props.toggle}>
      {props.label}
    </Button>
  );
}

type MenuRow = { label: string; action: (() => unknown) | null; danger: boolean };

/** The box a Menu or Popover sits in: kept for the focus hook, and handed to A2UI's accessibility ref. */
function useAnchor(accessibilityRef?: (element: Element | null) => void) {
  const anchor = useRef<HTMLSpanElement | null>(null);
  const ref = (el: HTMLSpanElement | null) => {
    anchor.current = el;
    accessibilityRef?.(el);
  };
  return { anchor, ref };
}

function PluginMenuView(props: { label: string; rows: MenuRow[]; variant?: string; weight: unknown; accessibilityRef?: (element: Element | null) => void }) {
  const { anchor, ref } = useAnchor(props.accessibilityRef);
  const [open, setOpen] = useState(false);
  const keys = useLayerFocus(open, anchor, "[role=menuitem]:not([disabled])", "menu");
  return (
    <span ref={ref} className={styles.anchor} style={weightStyle(props.weight)} {...keys}>
      <Menu trigger={(isOpen, toggle) => <Trigger open={isOpen} toggle={toggle} label={props.label} variant={props.variant} popup="menu" onOpen={setOpen} />}>
        {(close) =>
          props.rows.map((row, i) => (
            <MenuItem
              key={i}
              danger={row.danger}
              disabled={row.action === null}
              onClick={() => {
                close();
                // Inside the click itself: openUrl and copyText run only from a user activation.
                void row.action?.();
              }}
            >
              {row.label}
            </MenuItem>
          ))
        }
      </Menu>
    </span>
  );
}

export const PluginMenu = createComponentImplementation(MenuApi, ({ props, accessibilityRef }) => {
  const rows: MenuRow[] = (Array.isArray(props.items) ? props.items : []).map((item) => ({
    label: str(item?.label),
    action: typeof item?.action === "function" ? (item.action as () => unknown) : null,
    danger: item?.danger === true,
  }));
  return <PluginMenuView label={str(props.label)} rows={rows} variant={props.variant} weight={props.weight} accessibilityRef={accessibilityRef} />;
});

const FOCUSABLE = "button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex='-1'])";

function PopoverView(props: { label: string; content: string | null; variant?: string; buildChild: (id: string) => ReactNode; weight: unknown; accessibilityRef?: (element: Element | null) => void }) {
  const { anchor, ref } = useAnchor(props.accessibilityRef);
  const [open, setOpen] = useState(false);
  const keys = useLayerFocus(open, anchor, FOCUSABLE, "dialog");
  return (
    <span ref={ref} className={styles.anchor} style={weightStyle(props.weight)} {...keys}>
      <Menu bare trigger={(isOpen, toggle) => <Trigger open={isOpen} toggle={toggle} label={props.label} variant={props.variant} popup="dialog" onOpen={setOpen} />}>
        {() => (
          <div className={styles.popover} aria-label={props.label} data-plugin-popover="">
            {props.content && props.buildChild(props.content)}
          </div>
        )}
      </Menu>
    </span>
  );
}

/** The panel is portalled out of the deck but stays in the surface's React tree, so its inputs still write to the plugin's data model. */
export const PluginPopover = createComponentImplementation(PopoverApi, ({ props, buildChild, accessibilityRef }) => (
  <PopoverView label={str(props.label)} content={childId(props.content)} variant={props.variant} buildChild={buildChild} weight={props.weight} accessibilityRef={accessibilityRef} />
));

// ---- Tooltip

/**
 * The app's tooltip (ui/Tooltip's bubble) on [child], held by the trigger
 * itself: it shows after the app's rest on pointing or on keyboard focus,
 * and goes on leaving, a press or Escape. The trigger is the child's first
 * focusable control, else the wrapper, made reachable with Tab; either is
 * described by the role=tooltip.
 */
/** The row [el] is laid out in, when it is in one: its tooltip keeps clear of the whole line, not just [el]. */
function rowOf(el: Element): Element | null {
  // The box that lays [el] out, past display: contents wrappers; not holder(), which goes to the surface.
  let line = el.parentElement;
  while (line && line !== document.body && getComputedStyle(line).display === "contents") line = line.parentElement;
  if (!line || line === document.body) return null;
  const style = getComputedStyle(line);
  return style.display.includes("flex") && style.flexDirection.startsWith("row") ? line : null;
}

function TooltipView(props: { text: string; child: ReactNode; weight: unknown; accessibilityRef?: (element: Element | null) => void }) {
  const id = useId();
  const box = useRef<HTMLSpanElement | null>(null);
  const [open, setOpen] = useState(false);
  // Whether the child has a control of its own to focus; if not, the wrapper takes focus.
  const [ownFocus, setOwnFocus] = useState(false);
  const timer = useRef(0);
  // A press focuses without asking for the tooltip; only Tab and the like do.
  const pressed = useRef(false);

  const inner = () => box.current?.querySelector<HTMLElement>(FOCUSABLE) ?? null;
  useLayoutEffect(() => {
    const has = inner() !== null;
    if (has !== ownFocus) setOwnFocus(has);
    // The control the child brings is the trigger, so it carries the description.
    const control = inner();
    if (!control || !props.text) return;
    control.setAttribute("aria-describedby", id);
    return () => control.removeAttribute("aria-describedby");
  });
  useEffect(() => () => window.clearTimeout(timer.current), []);

  const show = () => {
    window.clearTimeout(timer.current);
    if (props.text) timer.current = window.setTimeout(() => setOpen(true), OPEN_AFTER);
  };
  const hide = () => {
    window.clearTimeout(timer.current);
    setOpen(false);
  };
  const gone = useCallback(() => setOpen(false), []);

  return (
    <span
      ref={(el) => {
        box.current = el;
        props.accessibilityRef?.(el);
      }}
      className={styles.tooltip}
      style={weightStyle(props.weight)}
      tabIndex={ownFocus ? undefined : 0}
      aria-describedby={!ownFocus && props.text ? id : undefined}
      onPointerEnter={(e) => e.pointerType !== "touch" && show()}
      onPointerLeave={hide}
      onPointerDown={() => {
        pressed.current = true;
        hide();
      }}
      onFocus={() => {
        if (!pressed.current) show();
        pressed.current = false;
      }}
      onBlur={(e) => {
        if (!box.current?.contains(e.relatedTarget as Node | null)) hide();
      }}
      // Escape puts it away, and goes on to whatever else answers it.
      onKeyDown={(e) => e.key === "Escape" && hide()}
    >
      {props.child}
      {open && box.current ? (
        <AnchoredTooltip el={box.current} text={props.text} id={id} clear={rowOf(box.current)} onGone={gone} />
      ) : (
        <span id={id} role="tooltip" hidden>
          {props.text}
        </span>
      )}
    </span>
  );
}

export const PluginTooltip = createComponentImplementation(TooltipApi, ({ props, buildChild, accessibilityRef }) => {
  const child = childId(props.child);
  return <TooltipView text={str(props.text)} child={child && buildChild(child)} weight={props.weight} accessibilityRef={accessibilityRef} />;
});

// ---- Stepper

type Step = { title: string; child: string | null };

function StepperView(props: {
  steps: Step[];
  at: number;
  go: (step: number) => void;
  finish: (() => unknown) | null;
  finishLabel: string;
  buildChild: (id: string) => ReactNode;
  weight: unknown;
  accessibilityRef?: (element: Element | null) => void;
}) {
  const { steps, at } = props;
  const base = useId();
  const step = steps[at]!;
  const last = at === steps.length - 1;
  // The step Back and Next count from: the one last moved to, which may not be drawn yet when keys come faster
  // than a redraw, and the data model's whenever that changes.
  const now = useRef(at);
  const drawn = useRef(at);
  if (drawn.current !== at) {
    drawn.current = at;
    now.current = at;
  }
  const move = (by: number) => {
    now.current = Math.min(steps.length - 1, Math.max(0, now.current + by));
    props.go(now.current);
  };
  return (
    <div ref={props.accessibilityRef} className={styles.stepper} style={weightStyle(props.weight)}>
      <ol className={styles.steps} aria-label={l10n.pluginContainers.steps}>
        {steps.map((s, i) => (
          <li key={i} className={cx(styles.step, i === at && styles.current, i < at && styles.done)}>
            <button
              type="button"
              className={styles.stepButton}
              aria-current={i === at ? "step" : undefined}
              aria-label={i < at ? l10n.pluginContainers.done(s.title) : undefined}
              disabled={i > at}
              onClick={() => {
                now.current = i;
                props.go(i);
              }}
            >
              <span className={styles.stepNumber} aria-hidden>
                {i < at ? <Check size={12} strokeWidth={3} /> : i + 1}
              </span>
              <span className={styles.title}>{s.title}</span>
            </button>
          </li>
        ))}
      </ol>
      {/* The chips show where the operator is; a screen reader hears it on each move. */}
      <div className={styles.visuallyHidden} aria-live="polite" id={`${base}-now`}>
        {l10n.pluginContainers.stepOf(at + 1, steps.length, step.title)}
      </div>
      {/* Every step in the one cell, so the box is as tall as the tallest and Back and Next never move. */}
      <div className={styles.stepBodies}>
        {steps.map((s, i) => (
          <div
            key={i}
            role={i === at ? "group" : undefined}
            aria-labelledby={i === at ? `${base}-now` : undefined}
            className={styles.stepBody}
            inert={i !== at}
            data-step-hidden={i !== at ? "" : undefined}
          >
            {s.child && props.buildChild(s.child)}
          </div>
        ))}
      </div>
      <div className={styles.stepActions}>
        <Button type="button" disabled={at === 0} onClick={() => move(-1)}>
          {l10n.pluginContainers.back}
        </Button>
        {!last && (
          <Button type="button" variant="primary" onClick={() => move(1)}>
            {l10n.pluginContainers.next}
          </Button>
        )}
        {last && props.finish && (
          // Inside the press itself, as a Button's action.
          <Button type="button" variant="primary" onClick={() => void props.finish?.()}>
            {props.finishLabel}
          </Button>
        )}
      </div>
    </div>
  );
}

export const PluginStepper = createComponentImplementation(StepperApi, ({ props, buildChild, accessibilityRef }) => {
  const steps: Step[] = (Array.isArray(props.steps) ? props.steps : []).map((s) => ({ title: str(s?.title), child: childId(s?.child) }));
  if (steps.length === 0) return null;
  const at = clampStep(props.value, steps.length);
  return (
    <StepperView
      steps={steps}
      at={at}
      go={(to) => props.setValue(clampStep(to, steps.length))}
      finish={typeof props.action === "function" ? props.action : null}
      finishLabel={str(props.finishLabel) || l10n.pluginContainers.finish}
      buildChild={buildChild}
      weight={props.weight}
      accessibilityRef={accessibilityRef}
    />
  );
});

// ---- Splitter

function SplitterView(props: {
  first: string | null;
  second: string | null;
  across: boolean;
  share: number;
  write: ((share: number) => void) | null;
  label: string;
  height: number | undefined;
  buildChild: (id: string) => ReactNode;
  weight: unknown;
  accessibilityRef?: (element: Element | null) => void;
}) {
  const box = useRef<HTMLDivElement | null>(null);
  const [wanted, setShare] = useState(props.share);
  // The data model's share wins when it changes under the split.
  useEffect(() => setShare(props.share), [props.share]);
  // The split's length along its axis: each pane keeps MIN_PANE_PX of it, however the value or the box changes.
  const [size, setSize] = useState(0);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    // Inside the border: what a pane's percentage is of.
    const measure = () => setSize(props.across ? el.clientWidth : el.clientHeight);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const watch = new ResizeObserver(measure);
    watch.observe(el);
    return () => watch.disconnect();
  }, [props.across]);
  const bounds = shareBounds(size);
  const share = clampShare(wanted, bounds);
  const start = useRef({ share: props.share, size: 0 });
  const live = useRef(share);
  live.current = share;
  const height = props.height ?? (props.across ? undefined : 280);
  return (
    <div
      ref={(el) => {
        box.current = el;
        props.accessibilityRef?.(el);
      }}
      className={cx(styles.split, props.across ? styles.across : styles.down)}
      style={{ ...weightStyle(props.weight), height }}
      // Home and End put the seam at its limits, as a separator's keys do; SplitSeam has the arrows.
      onKeyDown={(e) => {
        // Its own seam only, not the seam of a Splitter inside a pane.
        const seam = e.target as Element;
        if ((e.key !== "Home" && e.key !== "End") || seam.getAttribute("role") !== "separator" || seam.parentElement !== box.current) return;
        e.preventDefault();
        const el = box.current;
        const limits = shareBounds((props.across ? el?.clientWidth : el?.clientHeight) ?? 0);
        live.current = clampShare(e.key === "Home" ? limits.min : limits.max, limits);
        setShare(live.current);
        props.write?.(live.current);
      }}
    >
      <div className={styles.pane} style={{ flexBasis: `${share * 100}%` }}>
        {props.first && props.buildChild(props.first)}
      </div>
      <SplitSeam
        axis={props.across ? "x" : "y"}
        label={props.label}
        position={{ now: Math.round(share * 100), min: Math.round(bounds.min * 100), max: Math.round(bounds.max * 100) }}
        onStart={() => {
          const el = box.current;
          start.current = { share: live.current, size: (props.across ? el?.clientWidth : el?.clientHeight) ?? 0 };
        }}
        // A drag's distance, or SplitSeam's 16px for an arrow key. Kept at once, not at the redraw: the next key
        // starts from it, however soon it comes.
        onDrag={(moved) => {
          live.current = shareAfterDrag(start.current.share, moved, start.current.size);
          setShare(live.current);
        }}
        onEnd={() => props.write?.(live.current)}
        onReset={() => {
          setShare(props.share);
          props.write?.(props.share);
        }}
      />
      <div className={cx(styles.pane, styles.rest)}>{props.second && props.buildChild(props.second)}</div>
    </div>
  );
}

export const PluginSplitter = createComponentImplementation(SplitterApi, ({ props, context, buildChild, accessibilityRef }) => (
  <SplitterView
    first={childId(props.first)}
    second={childId(props.second)}
    across={props.direction !== "vertical"}
    share={clampShare(props.value ?? undefined)}
    write={isBound(context, "value") ? (share) => props.setValue(share) : null}
    label={str(props.label) || l10n.pluginContainers.resize}
    height={props.height}
    buildChild={buildChild}
    weight={props.weight}
    accessibilityRef={accessibilityRef}
  />
));

// ---- Hotkey

/** The plugin page or panel around [el], falling back to its nearest layout box when drawn standalone. */
function holder(el: Element | null): Element | null {
  const surface = el?.closest("main, [data-panel], [data-surface]") ?? null;
  if (surface) return surface;
  let at = el?.parentElement ?? null;
  while (at && at !== document.body && getComputedStyle(at).display === "contents") at = at.parentElement;
  return at;
}

function HotkeyView(props: { keys: string; label: string; fire: (() => unknown) | null; weight: unknown; accessibilityRef?: (element: Element | null) => void }) {
  const mac = useStore((s) => s.machine?.platform === "darwin");
  const platform = useStore((s) => s.machine?.platform);
  const { chords } = useBindings();
  const { plugin } = usePage();
  const hotkeys = usePlugins((s) => (plugin ? s.installed?.find((p) => p.manifest.id === plugin)?.manifest.contributes?.hotkeys : undefined));
  const stored = useObject("keyBindings");
  const self = useRef<HTMLSpanElement | null>(null);
  const spec = hotkeys?.find((h) => h.keys === props.keys || (props.label !== "" && h.title === props.label));
  const override = plugin && spec ? pluginOverridesOf(stored)[pluginKeyId(plugin, spec.id)] : undefined;
  const chord = override ?? parseHotkey(props.keys, mac);
  // Every shortcut the app answers, as the operator bound it and by default, and the window's own.
  const taken = [...Object.values(chords), ...KEY_ACTIONS.map((a) => defaultChord(a, mac)), ...systemChords(mac)];
  const refusal = chord ? hotkeyRefusal(chord, taken) : "types";
  const shown = chord ? chordLabel(chord, platform) : props.keys;
  const fire = useRef(props.fire);
  fire.current = props.fire;

  useEffect(() => {
    if (!chord || refusal) return;
    const scope = () => holder(self.current);
    // Where the last press landed: a click on the panel's plain ground leaves focus on the body, yet the surface is the one in use.
    let pressedInside = false;
    const onPointer = (event: PointerEvent) => {
      pressedInside = scope()?.contains(event.target as Node) ?? false;
    };
    const onKey = (event: KeyboardEvent) => {
      // A handler ahead of this one took it, or the Keyboard settings are recording a chord.
      if (event.defaultPrevented || event.repeat || event.isComposing || getState().keyCapturing) return;
      const pressed = chordOf(event);
      if (!pressed || !sameChord(pressed, chord)) return;
      const box = scope();
      if (!box) return;
      const active = document.activeElement;
      const inside = active && active !== document.body ? box.contains(active) : pressedInside;
      // A full Page (<main>) is the active view right after opening it from the sidebar, unless focus is in a dialog, deck panel or outside input.
      const pageDefault =
        box.tagName === "MAIN" &&
        (!active || active === document.body || (!active.closest("[role='dialog'], [data-panel], [data-surface]") && !active.matches("input, textarea, select, [contenteditable]")));
      if (!inside && !pageDefault) return;
      event.preventDefault();
      void fire.current?.();
    };
    // Bubbling, after the app's own capturing handlers; and it never stops the key going on.
    window.addEventListener("pointerdown", onPointer, true);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("pointerdown", onPointer, true);
      window.removeEventListener("keydown", onKey);
    };
    // The chord's parts, not the object made anew each render.
  }, [chord?.key, chord?.control, chord?.shift, chord?.alt, chord?.meta, refusal]); // eslint-disable-line react-hooks/exhaustive-deps

  // The plugin's author chose it, so it is told, not the operator: plugin_save warned of a typing chord or an app
  // default, and only here can a chord the operator rebound an action to be seen. The operator sees nothing.
  useEffect(() => {
    if (refusal) console.warn(`[plugin Hotkey] ${props.keys} is off: ${refusal === "taken" ? `${shown} is one of CommandSlate's own shortcuts here` : "it would type into a field; add mod"}.`);
  }, [props.keys, shown, refusal]);

  if (refusal) return null;
  // Drawn as nothing: an empty mark in the page tells it which container it serves. The chord is
  // listed in Settings > Keyboard under the plugin (contributes.hotkeys), where it can be rebound.
  return (
    <span
      ref={(el) => {
        self.current = el;
        props.accessibilityRef?.(el);
      }}
      hidden
      data-hotkey={shown}
      aria-keyshortcuts={shown
        .replace(/Cmd/g, "Meta")
        .replace(/Option/g, "Alt")
        .replace(/Ctrl/g, "Control")}
    />
  );
}

export const PluginHotkey = createComponentImplementation(HotkeyApi, ({ props, accessibilityRef }) => (
  <HotkeyView keys={str(props.keys)} label={str(props.label)} fire={typeof props.action === "function" ? props.action : null} weight={props.weight} accessibilityRef={accessibilityRef} />
));
