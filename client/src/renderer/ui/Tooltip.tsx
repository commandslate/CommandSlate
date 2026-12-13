// The app's tooltips. A `title` is the one way to give anything a tooltip:
// this layer, mounted once at the window's root, takes each title over the
// moment the pointer or keyboard focus reaches it, so the OS's own slow
// tooltip never shows, and draws its own after a short rest. Gliding from one
// to the next shows the next at once. What the title told a screen reader
// stays: it becomes the element's aria-label when it was its only name, and
// its aria-description otherwise.
import { useCallback, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";

import styles from "./Tooltip.module.scss";
import { placeTip } from "./tooltipPlace.ts";

/** A pointer resting this long on something shows its tooltip. */
export const OPEN_AFTER = 250;
/** For this long after a tooltip goes, the next one shows at once. */
export const WARM_FOR = 600;

/** What a tooltip can hang from: a title not yet taken over, or one that was. Frames keep their own. */
const NAMED = ":is([title], [data-tip]):not(iframe, webview, object, embed)";

/**
 * Takes [el]'s title over: the attribute goes (and with it the OS's tooltip),
 * its text is kept in data-tip and given to assistive technology as the title
 * gave it. Returns the text to show, or null when there is none. Run again
 * when the title is set anew, it takes the new text.
 */
export function adoptTitle(el: Element): string | null {
  const title = el.getAttribute("title");
  if (title === null) return el.getAttribute("data-tip");
  el.removeAttribute("title");
  const text = title.trim();
  if (!text) {
    el.removeAttribute("data-tip");
    return null;
  }
  el.setAttribute("data-tip", text);
  const own = el.textContent?.trim() ?? "";
  if (el.hasAttribute("data-tip-names")) {
    // It named the element before, so it still does.
    el.setAttribute("aria-label", text);
  } else if (!el.hasAttribute("aria-label") && !el.hasAttribute("aria-labelledby") && !own) {
    // An icon with no other name: the title was its name.
    el.setAttribute("aria-label", text);
    el.setAttribute("data-tip-names", "");
  } else if (el.getAttribute("aria-label") !== text && own !== text) {
    el.setAttribute("aria-description", text);
  }
  return text;
}

/** A tooltip on screen; [seq] tells one showing apart from the next, even on the same element. */
type Tip = { el: Element; text: string; instant: boolean; seq: number };
let seq = 0;

/** The window's tooltips; mount one, at the root. */
export function TooltipLayer() {
  const [tip, setTip] = useState<Tip | null>(null);

  // Listening from the commit, not after paint: a pointer already on its way
  // in the moment the window mounts (or a story's play function) is not missed.
  useLayoutEffect(() => {
    let timer = 0;
    let current: Element | null = null;
    let shown = false;
    let warmUntil = 0;
    // A press puts what was pressed out of reach until the pointer moves on.
    let pressed: Element | null = null;
    let watch: MutationObserver | null = null;

    const drop = (warm: boolean) => {
      window.clearTimeout(timer);
      watch?.disconnect();
      watch = null;
      if (shown && warm) warmUntil = performance.now() + WARM_FOR;
      shown = false;
      current = null;
      setTip(null);
    };
    const aim = (el: Element | null) => {
      if (el === current) return;
      drop(true);
      if (!el || el === pressed) return;
      pressed = null;
      // Taken over now, before the OS's own tooltip can come up.
      if (!adoptTitle(el)) return;
      current = el;
      const show = (instant: boolean) => {
        const text = adoptTitle(el);
        if (current !== el || !text) return;
        shown = true;
        setTip({ el, text, instant, seq: ++seq });
      };
      // The app setting the title anew while it is named: taken over again, and the tooltip follows.
      watch = new MutationObserver(() => {
        const text = adoptTitle(el);
        if (!text) drop(false);
        else if (shown) setTip((t) => (t && t.el === el ? { ...t, text } : t));
      });
      watch.observe(el, { attributes: true, attributeFilter: ["title"] });
      if (performance.now() < warmUntil) show(true);
      else timer = window.setTimeout(() => show(false), OPEN_AFTER);
    };
    const named = (target: EventTarget | null) => (target instanceof Element ? target.closest(NAMED) : null);

    const over = (e: PointerEvent) => {
      // Touch has no hover; a drag in progress wants nothing over it.
      if (e.pointerType === "touch" || e.buttons !== 0) return;
      aim(named(e.target));
    };
    // Off the window, or into a frame whose events this page does not see.
    const out = (e: PointerEvent) => {
      if (!(e.relatedTarget instanceof Element)) aim(null);
    };
    const press = () => {
      pressed = current;
      drop(false);
    };
    const quiet = () => drop(false);
    const focus = (e: FocusEvent) => {
      if (e.target instanceof Element && e.target.matches(":focus-visible")) aim(named(e.target));
    };
    const blur = (e: FocusEvent) => {
      if (current && e.target instanceof Node && current.contains(e.target)) drop(true);
    };

    document.addEventListener("pointerover", over);
    document.addEventListener("pointerout", out);
    document.addEventListener("pointerdown", press, true);
    document.addEventListener("wheel", quiet, { capture: true, passive: true });
    document.addEventListener("keydown", quiet, true);
    document.addEventListener("focusin", focus);
    document.addEventListener("focusout", blur);
    window.addEventListener("blur", quiet);
    window.addEventListener("resize", quiet);
    return () => {
      drop(false);
      document.removeEventListener("pointerover", over);
      document.removeEventListener("pointerout", out);
      document.removeEventListener("pointerdown", press, true);
      document.removeEventListener("wheel", quiet, { capture: true });
      document.removeEventListener("keydown", quiet, true);
      document.removeEventListener("focusin", focus);
      document.removeEventListener("focusout", blur);
      window.removeEventListener("blur", quiet);
      window.removeEventListener("resize", quiet);
    };
  }, []);

  const gone = useCallback(() => setTip(null), []);
  return tip ? <TipBox key={tip.seq} tip={tip} onGone={gone} /> : null;
}

/**
 * A tooltip a component shows itself, not one taken from a title: drawn and
 * placed like every other, but a real `role="tooltip"` under [id], for the
 * trigger's aria-describedby. [onGone] runs when [el] leaves the page.
 * With [clear], it goes above or below all of that element (the line [el]
 * sits in, say) rather than just [el], so it covers nothing beside it.
 */
export function AnchoredTooltip(props: { el: Element; text: string; id: string; instant?: boolean; clear?: Element | null; onGone: () => void }) {
  const { el, text, instant = false } = props;
  const tip = useMemo(() => ({ el, text, instant, seq: 0 }), [el, text, instant]);
  return <TipBox tip={tip} onGone={props.onGone} id={props.id} clear={props.clear} />;
}

/**
 * One tooltip, measured and then placed; it follows what it names, and goes when that does. With [id] it is a
 * role=tooltip a trigger is described by; with [clear] it keeps above or below that element too.
 */
function TipBox(props: { tip: Tip; onGone: () => void; id?: string; clear?: Element | null }) {
  const { tip, onGone } = props;
  const box = useRef<HTMLDivElement>(null);
  const [place, setPlace] = useState<CSSProperties & { side?: string }>({ visibility: "hidden" });

  useLayoutEffect(() => {
    let frame = 0;
    let last = "";
    const fit = () => {
      const own = tip.el.getBoundingClientRect();
      if (!tip.el.isConnected || (own.width === 0 && own.height === 0)) return onGone();
      // Across from what it names, over or under all of [clear].
      const line = props.clear?.isConnected ? props.clear.getBoundingClientRect() : own;
      const top = Math.min(own.top, line.top);
      const at = { left: own.left, width: own.width, top, height: Math.max(own.top + own.height, line.top + line.height) - top };
      const size = box.current?.getBoundingClientRect();
      const key = `${at.left},${at.top},${at.width},${at.height},${size?.width},${size?.height}`;
      if (size && key !== last) {
        last = key;
        const { left, top, side } = placeTip(at, size, { width: window.innerWidth, height: window.innerHeight });
        setPlace({ left, top, side });
      }
      frame = requestAnimationFrame(fit);
    };
    fit();
    return () => cancelAnimationFrame(frame);
  }, [tip, onGone, props.clear]);

  const { side, ...style } = place;
  return createPortal(
    <div
      ref={box}
      className={styles.tip}
      style={style}
      data-tooltip=""
      data-side={side}
      data-instant={tip.instant ? "" : undefined}
      {...(props.id ? { id: props.id, role: "tooltip" } : { "aria-hidden": true })}
    >
      {tip.text}
    </div>,
    document.body,
  );
}
