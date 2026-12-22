// A side panel opened over the view, for a window with no room to dock it
// beside. It is a dialog: the keyboard goes into it and stays there until it
// closes, by its close button, a click outside it, Escape or its toggle, and
// then goes back where it was.
import { createContext, useContext, useEffect, useRef, type KeyboardEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";

import { cx } from "./cx.ts";
import styles from "./Flyover.module.scss";

/** Inside a flyover, how to close it, for the panel's own close button; null when the panel is docked. */
const FlyoverClose = createContext<(() => void) | null>(null);
export const useFlyoverClose = () => useContext(FlyoverClose);

/**
 * A click that picked something: on a button, link or menu item that neither
 * opens a menu nor folds a group nor only changes what the flyover lists
 * (data-flyover-stay), and not inside a dialog opened from the flyover, which
 * closing it would take away.
 */
function picked(target: EventTarget, panel: HTMLElement | null): boolean {
  if (!(target instanceof Element)) return false;
  const control = target.closest('button, a[href], [role="button"], [role="menuitem"], [role="menuitemradio"], [role="option"]');
  if (!control || control.matches(":disabled, [aria-haspopup], [aria-expanded], [data-flyover-stay]") || control.closest("[data-menu-anchor]")) return false;
  const dialog = control.closest('[role="dialog"]');
  return dialog === null || dialog === panel;
}

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

export function Flyover(props: {
  side: "left" | "right";
  /** The panel's width; the caller keeps it inside the window. */
  width: number;
  label: string;
  onClose: () => void;
  /**
   * A list picked from and left (the thread list): a pick in it, or in a menu
   * opened from it, closes it. Opening a menu or folding a group is not a pick.
   */
  closeOnPick?: boolean;
  children: ReactNode;
}) {
  const { onClose } = props;
  const panel = useRef<HTMLDivElement>(null);

  // In on opening, at the panel's close button; back to what had the keyboard on closing.
  useEffect(() => {
    const before = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const box = panel.current;
    const start = box?.querySelector<HTMLElement>("[data-flyover-close]") ?? box;
    start?.focus({ preventScroll: true });
    // Focus taken behind the scrim (a composer claiming the caret for a new chat) comes back in; a menu or dialog opened from the panel keeps it.
    const guard = (e: FocusEvent) => {
      const at = e.target;
      if (!box || !(at instanceof Element) || box.contains(at) || at.closest('[role="dialog"], [role="menu"], [data-menu-layer]')) return;
      (box.querySelector<HTMLElement>("[data-flyover-close]") ?? box).focus({ preventScroll: true });
    };
    document.addEventListener("focusin", guard);
    return () => {
      document.removeEventListener("focusin", guard);
      const lost = document.activeElement === null || document.activeElement === document.body || box?.contains(document.activeElement);
      if (before?.isConnected && lost) before.focus({ preventScroll: true });
    };
  }, []);

  const onKeyDown = (e: KeyboardEvent) => {
    const box = panel.current;
    // A key from a menu portalled out of the panel is that menu's: Escape closes the menu first.
    if (!box || !box.contains(e.target as Node)) return;
    if (e.key === "Escape") {
      if (e.defaultPrevented || document.querySelector("[data-menu-layer], [role=menu]")) return;
      e.stopPropagation();
      onClose();
      return;
    }
    if (e.key !== "Tab") return;
    const stops = [...box.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((el) => el.getClientRects().length > 0 && !el.closest("[inert]"));
    const first = stops[0];
    const last = stops.at(-1);
    if (!first || !last) return;
    const at = document.activeElement;
    if (e.shiftKey && (at === first || at === box)) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && at === last) {
      e.preventDefault();
      first.focus();
    }
  };

  return createPortal(
    <div className={styles.layer}>
      <div className={styles.scrim} onMouseDown={onClose} aria-hidden />
      <div
        ref={panel}
        className={cx(styles.panel, styles[props.side])}
        style={{ width: props.width }}
        role="dialog"
        aria-modal="true"
        aria-label={props.label}
        tabIndex={-1}
        data-flyover={props.side}
        onKeyDown={onKeyDown}
        // A React click, so one in a menu portalled out of the panel arrives here too.
        onClick={props.closeOnPick ? (e) => picked(e.target, panel.current) && onClose() : undefined}
      >
        <FlyoverClose.Provider value={onClose}>{props.children}</FlyoverClose.Provider>
      </div>
    </div>,
    document.body,
  );
}
